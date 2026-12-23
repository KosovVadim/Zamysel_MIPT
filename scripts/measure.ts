// Замеры на одинаковом наборе запросов: npm run measure. Итог — таблица и docs/measurements.json. Идёт меньше минуты.
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { cpus, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { localEmbedder } from '../src/embeddings.ts';

const N = 60, port = 3990 + Math.floor(Math.random() * 1000), origin = `http://127.0.0.1:${port}`, dir = await mkdtemp(join(tmpdir(), 'zamysel-measure-'));
const env = { ...process.env, ZAMYSEL_MODE: 'demo', DATA_DIR: dir, PUBLIC_URL: origin, PORT: String(port), FILES_DIR: join(dir, 'files'), APP_SECRET: randomBytes(32).toString('hex') };
const run = (args: string[]) => new Promise<void>((ok, no) => spawn(process.execPath, args, { env, stdio: ['ignore', 'ignore', 'inherit'] }).on('exit', c => c ? no(new Error(`${args[0]}: код ${c}`)) : ok()));
const pct = (v: number[], p: number) => [...v].sort((a, b) => a - b)[Math.ceil(v.length * p) - 1];
const round = (n: number) => Math.round(n * 10) / 10;
try {
  await run(['scripts/cli.ts', 'demo']);
  const cold: number[] = []; let server: ReturnType<typeof spawn> | undefined;
  for (let i = 0; i < 3; i++) { // холодный старт: от запуска процесса до первого ответа /ready
    if (server) { const gone = new Promise(r => server!.once('exit', r)); server.kill('SIGTERM'); await gone; }
    const t = performance.now(); server = spawn(process.execPath, ['src/server.ts'], { env, stdio: 'ignore' });
    while (!await fetch(`${origin}/ready`).then(r => r.ok, () => false)) { if (performance.now() - t > 30_000) throw new Error('сервер не поднялся'); await new Promise(r => setTimeout(r, 10)); }
    cold.push(performance.now() - t);
  }
  const H = { 'Content-Type': 'application/json', Origin: origin }, accounts = JSON.parse(await readFile(join(dir, 'demo-accounts.json'), 'utf8'));
  const login = await fetch(`${origin}/api/v1/auth/login`, { method: 'POST', headers: H, body: JSON.stringify({ login: 'anna.demo', password: accounts['anna.demo'] }) }), cookie = login.headers.get('set-cookie')!.split(';')[0];
  const api = async (method: string, path: string, body?: unknown) => { const r = await fetch(`${origin}/api/v1${path}`, { method, headers: { ...H, cookie }, body: body ? JSON.stringify(body) : undefined }), text = await r.text(); if (!r.ok) throw new Error(`${path}: ${text}`); return { text, data: JSON.parse(text) }; };
  const projectId = (await api('GET', '/projects')).data.items[0].id as string, P = `/projects/${projectId}`, m = (await api('GET', `${P}/manifest`)).data;
  const questions = (JSON.parse(await readFile('demo/questions.json', 'utf8')) as { text: string }[]).map(q => q.text);

  // Тот же вопрос через MCP: вместе с проверкой токена и упаковкой ответа протокола.
  const redirect_uri = 'http://127.0.0.1:9/cb', verifier = randomBytes(32).toString('base64url'), json = (r: Response) => r.json() as Promise<any>;
  const { client_id } = await json(await fetch(`${origin}/oauth/register`, { method: 'POST', headers: H, body: JSON.stringify({ client_name: 'measure', redirect_uris: [redirect_uri] }) }));
  const go = await fetch(`${origin}/oauth/authorize?${new URLSearchParams({ client_id, redirect_uri, response_type: 'code', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') })}`, { redirect: 'manual' });
  const consent = await json(await fetch(`${origin}/oauth/consent`, { method: 'POST', headers: { ...H, cookie }, body: JSON.stringify({ id: new URL(go.headers.get('location')!).searchParams.get('oauth_request'), approve: true }) }));
  const { access_token } = await json(await fetch(`${origin}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id, redirect_uri, code: new URL(consent.redirect).searchParams.get('code')!, code_verifier: verifier }) }));
  const mcp = async (name: string, args: object) => { const r = await fetch(`${origin}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${access_token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }), text = await r.text(); if (!r.ok || text.includes('"isError":true')) throw new Error(text); return { text }; };

  const cases: Record<string, (i: number) => Promise<{ text: string }>> = {
    'manifest': () => api('GET', `${P}/manifest`),
    'query search': i => api('POST', '/query', { mode: 'search', projectId, text: questions[i % questions.length] }),
    'query list (задачи)': () => api('POST', '/query', { mode: 'list', projectId, view: 'tasks' }),
    'sync без изменений': () => api('POST', `${P}/sync`, { cursor: m.cursor }),
    'запись (create)': i => api('POST', `${P}/mutations`, { operations: [{ requestId: randomUUID(), op: 'create', object: { type: 'task', title: `Замер ${i}` } }] }),
    'mcp query search': i => mcp('query', { mode: 'search', projectId, text: questions[i % questions.length] }),
  };
  const rows: Record<string, unknown>[] = [];
  for (const [name, f] of Object.entries(cases)) {
    for (let i = 0; i < 5; i++) await f(i); // прогрев не учитывается
    const ms: number[] = [], bytes: number[] = [];
    for (let i = 0; i < N; i++) { const t = performance.now(), r = await f(i); ms.push(performance.now() - t); bytes.push(Buffer.byteLength(r.text)); }
    rows.push({ операция: name, 'p50, мс': round(pct(ms, 0.5)), 'p95, мс': round(pct(ms, 0.95)), 'ответ, байт (медиана)': pct(bytes, 0.5) });
  }
  const t = performance.now(), embedder = await localEmbedder('.models'), modelLoad = performance.now() - t, embed: number[] = [];
  for (let i = 0; i < N + 5; i++) { const s = performance.now(); await embedder.embed([questions[i % questions.length]], 'query'); if (i >= 5) embed.push(performance.now() - s); }
  server!.kill('SIGTERM');
  const result = { date: new Date().toISOString(), machine: `${cpus()[0].model}, ${Math.round(totalmem() / 2 ** 30)} ГБ, Node ${process.version}`, database: process.env.DATABASE_URL ? 'Postgres' : 'PGlite', requests: N, coldStartMs: cold.map(Math.round), embedding: { modelLoadMs: Math.round(modelLoad), p50: round(pct(embed, 0.5)), p95: round(pct(embed, 0.95)) }, operations: rows };
  console.table(rows); console.log('Холодный старт, мс:', result.coldStartMs.join(', '), '| модель:', JSON.stringify(result.embedding));
  await writeFile('docs/measurements.json', `${JSON.stringify(result, null, 2)}\n`);
} finally { await rm(dir, { recursive: true, force: true }); }
