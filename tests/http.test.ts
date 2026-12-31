// Весь путь через настоящий HTTP: вход, приглашение, OAuth, MCP-клиент, веб, история, sync второго клиента.
import assert from 'node:assert/strict';
import { createHmac, createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { serve } from '@hono/node-server';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { worker } from '../scripts/worker.ts';
import { createApp } from '../src/app.ts';
import { endpoints, errorBody, manifest, mutationResults, objectDto, openapi, queryResponse, syncResponse, type Endpoint } from '../src/contract.ts';
import { migrate, openDatabase } from '../src/db.ts';
import { testDatabase } from './helpers.ts';

let app: Awaited<ReturnType<typeof createApp>>, origin: string, stop: () => Promise<void>;
const logs: Record<string, unknown>[] = [];
before(async () => {
  const { url, drop } = await testDatabase(), dir = await mkdtemp(join(tmpdir(), 'zamysel-')), db = await openDatabase({ url });
  await migrate(db);
  const server: any = serve({ fetch: (r: Request, env: any) => app.fetch(r, env), port: 0, hostname: '127.0.0.1' });
  await new Promise(done => server.listening ? done(null) : server.once('listening', done));
  origin = `http://127.0.0.1:${server.address().port}`;
  app = await createApp({ db, publicUrl: origin, secret: 'k', filesDir: dir, embedder: null, eventSender: req => receiver(req), log: e => logs.push(e) });
  stop = async () => { server.closeAllConnections(); await new Promise(d => server.close(d)); await app.files.stop(); await db.close(); await drop(); await rm(dir, { recursive: true, force: true }); };
});
after(() => stop());

/** Клиент фронта: каждый ответ сверяется со схемой контракта, как это делает контрактный тест. */
function browser() {
  let cookie = '';
  const raw = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => fetch(`${origin}${path}`, { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(method === 'GET' ? {} : { Origin: origin }), cookie, ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { raw, get cookie() { return cookie; }, async call(method: string, path: string, body?: unknown): Promise<any> {
    const r = await raw(method, `/api/v1${path}`, body), data = await r.json();
    const set = r.headers.get('set-cookie'); if (set) { assert.match(set, /HttpOnly; SameSite=Strict/); cookie = set.split(';')[0]; }
    if (!r.ok) { errorBody.parse(data.error); throw Object.assign(new Error(data.error.message), { status: r.status, code: data.error.code, details: data.error.details }); }
    const plain = path.split('?')[0], found = (Object.entries(endpoints) as [string, Endpoint][]).find(([k]) => k.split(' ')[0] === method && new RegExp(`^${k.split(' ')[1].replace(/\{\w+\}/g, '[^/]+')}$`).test(plain));
    found![1].response.parse(data);
    return data;
  } };
}
const pkce = () => { const verifier = randomBytes(32).toString('base64url'); return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }; };
async function oauth(who: ReturnType<typeof browser>, name = 'Клиент') {
  const redirect_uri = 'http://127.0.0.1:9/callback', { verifier, challenge } = pkce();
  const client = await (await fetch(`${origin}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: name, redirect_uris: [redirect_uri] }) })).json();
  const q = new URLSearchParams({ client_id: client.client_id, redirect_uri, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 's', resource: `${origin}/mcp` });
  const go = await fetch(`${origin}/oauth/authorize?${q}`, { redirect: 'manual' }), id = new URL(go.headers.get('location')!).searchParams.get('oauth_request')!;
  assert.equal((await (await who.raw('GET', `/oauth/consent?id=${id}`)).json()).client, name);
  const back = new URL((await (await who.raw('POST', '/oauth/consent', { id, approve: true })).json()).redirect);
  assert.deepEqual([back.searchParams.get('state'), back.searchParams.get('iss')], ['s', origin]);
  const token = (body: Record<string, string>) => fetch(`${origin}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: client.client_id, ...body }) });
  const grant = { grant_type: 'authorization_code', code: back.searchParams.get('code')!, redirect_uri, code_verifier: verifier };
  return { token, grant, tokens: async () => (await token(grant)).json() };
}
async function agent(access: string) {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${access}` } } }));
  return { client, call: async (name: string, args: Record<string, unknown>): Promise<any> => {
    const r: any = await client.callTool({ name, arguments: args });
    const text = r.content.map((c: any) => c.text).join('');
    assert.ok(!text.includes('{"'), 'JSON не дублируется в тексте');
    if (r.isError) throw Object.assign(new Error(text), r.structuredContent.error);
    return r.structuredContent;
  } };
}

test('Открытая регистрация создаёт личный аккаунт без доступа к чужому проекту', async () => {
  const owner = await app.access.createUser({ login: 'signup-private-owner', name: 'Владелец', password: 'длинный-пароль' });
  const privateProject = await app.createProject({ userId: owner.id, channel: 'system' }, { name: 'Закрытый проект', requestId: 'private' });
  const visitor = browser(), account = { name: 'Новый участник', login: 'Signup.Test', password: 'регистрация-пароль' };
  assert.equal((await visitor.raw('POST', '/api/v1/auth/signup', account, { Origin: 'https://other.example' })).status, 403);
  const { user } = await visitor.call('POST', '/auth/signup', account);
  assert.equal(user.login, 'signup.test');
  assert.equal((await visitor.call('GET', '/me')).user.id, user.id);
  assert.deepEqual((await visitor.call('GET', '/projects')).items, []);
  await assert.rejects(visitor.call('GET', `/projects/${privateProject.id}/manifest`), { status: 404 });
  await assert.rejects(browser().call('POST', '/auth/signup', account), { status: 409, code: 'LOGIN_TAKEN' });
  const own = await visitor.call('POST', '/projects', { name: 'Мой проект', requestId: 'first-project' });
  await visitor.call('POST', '/auth/logout');
  const next = browser();
  assert.equal((await next.call('POST', '/auth/login', { login: account.login, password: account.password })).user.id, user.id);
  assert.deepEqual((await next.call('GET', '/projects')).items.map((item: { id: string }) => item.id), [own.id]);
});

test('A07 и A14: приглашение, задача от агента, статус из веба, дельта и история', async () => {
  const anna = browser(), boris = browser();
  await app.access.createUser({ login: 'anna', name: 'Анна', password: 'длинный-пароль-1' });
  await assert.rejects(anna.call('POST', '/auth/login', { login: 'anna', password: 'неверный' }), { status: 401 });
  await anna.call('POST', '/auth/login', { login: 'Anna', password: 'длинный-пароль-1' });
  const project = await anna.call('POST', '/projects', { name: 'ОСП', preset: 'osp', requestId: 'p' }), P = `/projects/${project.id}`;
  const invite = await anna.call('POST', `${P}/invites`, { requestId: 'i' }), token = new URL(invite.url).hash.slice(8);
  const page = await (await fetch(invite.url)).text();
  const imageUrl = origin + '/invite.png?card=' + invite.inviteId;
  assert.ok(page.includes('property="og:title" content="ОСП"'));
  assert.ok(page.includes(imageUrl) && !page.includes(token));
  const image = await fetch(imageUrl);
  assert.equal(image.headers.get('content-type'), 'image/png');
  const bytes = Buffer.from(await image.arrayBuffer());
  assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [1200,630]);
  assert.equal((await boris.call('POST', '/invites/preview', { token })).invitedBy, 'Анна');
  await assert.rejects(boris.call('POST', '/auth/register', { token: 'чужой', name: 'Б', login: 'boris', password: 'длинный-пароль-2' }), { status: 410 });
  await boris.call('POST', '/auth/register', { token, name: 'Борис', login: 'boris', password: 'длинный-пароль-2' });
  assert.equal((await boris.call('GET', '/projects')).items.length, 0, 'до подтверждения доступа нет');
  await boris.call('POST', '/invites/accept', { token });
  assert.equal((await fetch(imageUrl)).status, 404);

  const [a, b] = await Promise.all([anna, boris].map(async w => agent((await (await oauth(w)).tokens()).access_token)));
  const second = await agent((await (await oauth(boris, 'Второй клиент')).tokens()).access_token);
  assert.equal((await a.call('members', { op: 'list', projectId: project.id })).items.length, 2, 'второй клиент не создаёт участника');
  assert.equal((await second.call('projects', { op: 'manifest', projectId: project.id })).selfMemberId, (await b.call('projects', { op: 'manifest', projectId: project.id })).selfMemberId);
  assert.deepEqual((await a.client.listTools()).tools.map(t => t.name).sort(), ['files', 'members', 'mutate', 'projects', 'query', 'sync']);

  const m = manifest.parse(await b.call('projects', { op: 'manifest', projectId: project.id }));
  assert.ok(!JSON.stringify(m).includes('Опиши запрос команды') && JSON.stringify(m).length < 6000, 'manifest не выгружает тексты');
  const borisId = m.selfMemberId, mine = { types: ['task'], assigneeId: borisId };
  const { syncCursor } = queryResponse.parse(await b.call('query', { mode: 'list', projectId: project.id, filters: mine }));
  const made = mutationResults.parse(await a.call('mutate', { projectId: project.id, operations: [{ requestId: '1', op: 'create', object: { type: 'task', title: 'Договориться о встрече', fields: { assigneeId: borisId } } }] }));
  const r = made.results[0]; assert.ok(r.ok);
  const got = syncResponse.parse(await b.call('sync', { projectId: project.id, cursor: syncCursor, filters: mine }));
  assert.deepEqual(got.changes.map(c => [c.kind, c.objectId]), [['created', r.objectId]]);

  for (const view of ['tasks', 'kanban']) assert.equal((await boris.call('POST', '/query', { mode: 'list', projectId: project.id, view })).items[0].id, r.objectId);
  await boris.call('POST', `${P}/mutations`, { operations: [{ requestId: '2', op: 'patch', objectId: r.objectId, baseVersion: 1, patch: { fields: { status: 'doing' } } }] });
  const seen = objectDto.parse(await a.call('query', { mode: 'get', projectId: project.id, id: r.objectId }));
  assert.deepEqual([seen.fields.status, seen.version], ['doing', 2]);
  const history = await anna.call('GET', `${P}/activity?objectId=${r.objectId}`);
  assert.deepEqual(history.items.map((i: any) => [i.actor.displayName, i.channel]), [['Борис', 'web'], ['Анна', 'mcp']]);
  // Недоступный источник: агент видит дату последней успешной проверки, а не дату сбоя.
  const { results: [prog] } = await a.call('mutate', { projectId: project.id, operations: [{ requestId: '3', op: 'create', object: { type: 'program', title: 'Программа', fields: {}, sources: [{ source: 'Каталог', externalId: '1', fetchedAt: '2026-12-01T00:00:00Z' }] } }] });
  await a.call('mutate', { projectId: project.id, operations: [{ requestId: '4', op: 'source_check', objectId: prog.objectId, source: 'Каталог', ok: false, reason: 'нет связи' }] });
  const stale: any = await a.client.callTool({ name: 'query', arguments: { mode: 'get', projectId: project.id, id: prog.objectId } });
  assert.match(stale.content[0].text, /«Каталог» сейчас недоступен; последняя успешная проверка: 2026-12-01/);
  await assert.rejects(a.call('query', { mode: 'get', projectId: project.id }), { code: 'VALIDATION' });
  await assert.rejects(b.call('members', { op: 'invite', projectId: project.id, requestId: 'z' }), { code: 'FORBIDDEN' });

  // A11: отзыв действует на открытый веб, активный MCP и временную ссылку одновременно.
  const up = await b.call('files', { op: 'prepare', projectId: project.id, name: 'a.txt', mime: 'text/plain', size: 6, requestId: 'f' });
  assert.equal((await fetch(up.url, { method: 'PUT', body: 'привет'.slice(0, 3) })).status, 200);
  const f = await b.call('files', { op: 'complete', projectId: project.id, uploadId: up.uploadId, requestId: 'g' }); await app.files.idle();
  const file = await boris.call('GET', `${P}/files/${f.fileId}?download=1`);
  assert.equal(file.text, 'при'); assert.equal(await (await fetch(file.downloadUrl)).text(), 'при');
  const { results: [node] } = await a.call('mutate', { projectId: project.id, operations: [{ requestId: 'n', op: 'create',
    object: { type: 'node', title: 'Документы', fields: { memory: 'Проверять даты' }, links: [{ relation: 'context', toId: f.fileId }] } }] });
  assert.equal((await boris.call('GET', `${P}/nodes`)).items[0].materials, 1);
  assert.equal((await b.call('query', { projectId: project.id, mode: 'nodes' })).items[0].id, node.objectId);
  await b.call('mutate', { projectId: project.id, operations: [{ requestId: 'dispatch', op: 'dispatch', objectId: r.objectId, baseVersion: 2, nodeId: 'auto' }] });
  assert.equal((await boris.call('GET', `${P}/queue?nodeId=${node.objectId}`)).items[0].id, r.objectId);
  const packet = await b.call('query', { projectId: project.id, mode: 'context', id: node.objectId, taskId: r.objectId });
  assert.equal(packet.items[0].excerpt, 'при');
  assert.deepEqual(packet, await boris.call('GET', `${P}/nodes/${node.objectId}/context?taskId=${r.objectId}`));
  const bounded = { projectId: project.id, mode: 'context', id: node.objectId, taskId: r.objectId, budget: 8000 };
  const compact = await b.call('query', bounded);
  assert.equal(compact.coverage.budget, 8000);
  assert.deepEqual(compact, await boris.call('GET', `${P}/nodes/${node.objectId}/context?taskId=${r.objectId}&budget=8000`));
  await assert.rejects(b.call('query', { ...bounded, cursor: r.objectId }), { code: 'VALIDATION' });
  await assert.rejects(b.call('query', { ...bounded, mode: 'queue' }), { code: 'VALIDATION' });
  for (const budget of [7999, 64001])
    assert.ok((await b.client.callTool({ name: 'query', arguments: { ...bounded, budget } })).isError);
  await anna.call('DELETE', `${P}/members/${borisId}`);
  await assert.rejects(b.call('query', { projectId: project.id, mode: 'context', id: node.objectId }), { code: 'NOT_FOUND' });
  await assert.rejects(b.call('sync', { projectId: project.id, cursor: got.nextCursor, filters: mine }), { code: 'NOT_FOUND' });
  await assert.rejects(boris.call('GET', `${P}/manifest`), { status: 404 });
  assert.equal((await fetch(file.downloadUrl)).status, 410);
  assert.equal((await boris.call('GET', '/projects')).items.length, 0);
  await Promise.all([a, b, second].map(x => x.client.close()));
});

/** Человек со своим аккаунтом и подключённым агентом. */
async function person(login: string, name: string) {
  const web = browser(); await web.call('POST', '/auth/signup', { login, name, password: `пароль-для-${login}` });
  return { web, ...await agent((await (await oauth(web, `Агент ${name}`)).tokens()).access_token) };
}
test('MCP: агент вступает по ссылке, настраивает проект, сохраняет файл и читает историю', async () => {
  const owner = await person('mcp.owner', 'Ольга'), guest = await person('mcp.guest', 'Глеб'), third = await person('mcp.third', 'Тая');
  const { id: projectId } = await owner.call('projects', { op: 'create', name: 'Акселератор', description: 'Осенний набор', icon: '23', preset: 'osp', requestId: 'p' });
  const invite = await owner.call('members', { op: 'invite', projectId, requestId: 'i' });

  // Вступление: просмотр не расходует ссылку и не даёт доступа, вторая попытка по одноразовой ссылке отклоняется.
  assert.deepEqual(await guest.call('members', { op: 'preview', link: invite.url }), { projectName: 'Акселератор', invitedBy: 'Ольга', expiresAt: invite.expiresAt });
  await assert.rejects(guest.call('projects', { op: 'manifest', projectId }), { code: 'NOT_FOUND' });
  assert.equal((await guest.call('members', { op: 'join', link: `Вот ссылка: ${invite.url}` })).projectId, projectId);
  await assert.rejects(third.call('members', { op: 'join', link: invite.url }), { code: 'INVITE_GONE' });
  const shared = await owner.call('members', { op: 'invite', projectId, requestId: 's', shared: true });
  await third.call('members', { op: 'join', link: shared.url });
  await owner.call('members', { op: 'revokeShared', projectId });
  await assert.rejects(guest.call('members', { op: 'preview', link: shared.url }), { code: 'INVITE_GONE' });
  await assert.rejects(guest.call('members', { op: 'list' }), { code: 'VALIDATION' });

  // Настройка проекта: меняются только переданные поля, участнику она закрыта.
  await owner.call('projects', { op: 'update', projectId, name: 'Акселератор 2027' });
  const [listed] = (await guest.call('projects', { op: 'list' })).items;
  assert.deepEqual([listed.name, listed.description, listed.icon], ['Акселератор 2027', 'Осенний набор', '23']);
  await assert.rejects(owner.call('projects', { op: 'update', projectId }), { code: 'VALIDATION' });
  await owner.call('projects', { op: 'setTrustedSources', projectId, sources: ['Каталог'] });
  const { type: _, version, ...definition } = await owner.call('query', { mode: 'schema', projectId, type: 'startup' });
  definition.fields.city = { type: 'text', label: 'Город' };
  assert.equal((await owner.call('projects', { op: 'extendSchema', projectId, type: 'startup', definition })).version, version + 1);
  for (const args of [{ op: 'update', name: 'Чужое' }, { op: 'setTrustedSources', sources: [] }, { op: 'extendSchema', type: 'startup', definition }]) await assert.rejects(guest.call('projects', { projectId, ...args }), { code: 'FORBIDDEN' });
  const { results: [team] } = await guest.call('mutate', { projectId, operations: [{ requestId: 't', op: 'create', object: { type: 'startup', title: 'Сенсор', fields: { city: 'Долгопрудный' } } }] });
  assert.ok(team.ok, 'новое поле доступно сразу');

  // Файл одним вызовом: повтор не создаёт копию, другой текст с тем же ключом отклоняется.
  const upload = { op: 'upload', projectId, name: 'Встреча.md', text: '# Итог\nПилот в марте', requestId: 'f' };
  const { fileId } = await guest.call('files', upload);
  assert.equal((await guest.call('files', upload)).fileId, fileId);
  await assert.rejects(guest.call('files', { ...upload, text: 'другое' }), { code: 'IDEMPOTENCY_MISMATCH' });
  await assert.rejects(guest.call('files', { ...upload, mime: 'application/pdf', requestId: 'g' }), { code: 'UNSUPPORTED_TYPE' });
  await app.files.idle();
  assert.equal((await owner.call('files', { op: 'read', projectId, id: fileId })).text, '# Итог\nПилот в марте');
  await assert.rejects(owner.call('files', { op: 'retry', projectId, id: fileId }), { code: 'NOT_FOUND' });

  // История и отметка о прочтении.
  const history = await owner.call('query', { mode: 'history', projectId, id: team.objectId });
  assert.deepEqual(history.items.map((i: any) => [i.actor.displayName, i.channel, i.kind]), [['Глеб', 'mcp', 'created']]);
  assert.ok((await owner.call('query', { mode: 'history', projectId, limit: 3 })).nextCursor);
  const [before] = (await owner.call('projects', { op: 'list' })).items; assert.ok(before.unread > 0);
  await owner.call('projects', { op: 'seen', projectId, seq: before.seq });
  assert.equal((await owner.call('projects', { op: 'list' })).items[0].unread, 0);
  await Promise.all([owner, guest, third].map(x => x.client.close()));
});

test('два агента: одновременные правки, конфликт с решением и выборочная дельта по страницам', async () => {
  const a = await person('pair.a', 'Аня'), b = await person('pair.b', 'Боря');
  const { id: projectId } = await a.call('projects', { op: 'create', name: 'Пара', preset: 'osp', requestId: 'p' });
  await b.call('members', { op: 'join', link: (await a.call('members', { op: 'invite', projectId, requestId: 'i' })).url });
  const me = (await b.call('projects', { op: 'manifest', projectId })).selfMemberId, aId = (await a.call('projects', { op: 'manifest', projectId })).selfMemberId;
  const one = async (who: typeof a, op: Record<string, unknown>) => (await who.call('mutate', { projectId, operations: [{ requestId: randomUUID(), ...op }] })).results[0];
  const drain = async (who: typeof a, cursor: string, filters?: object, limit = 2) => {
    const changes: any[] = []; for (;;) { const d = await who.call('sync', { projectId, cursor, filters, limit }); changes.push(...d.changes); cursor = d.nextCursor; if (!d.hasMore) return { changes, cursor }; }
  };
  const mine = { types: ['task'], assigneeId: me };
  const everything = (await b.call('query', { mode: 'list', projectId })).syncCursor;
  let cursor = (await b.call('query', { mode: 'list', projectId, filters: mine })).syncCursor;

  const task = await one(a, { op: 'create', object: { type: 'task', title: 'Встреча', fields: { assigneeId: me, dueDate: '2027-01-15' } } });
  const other = await one(a, { op: 'create', object: { type: 'task', title: 'Чужая', fields: { assigneeId: aId } } });
  await one(a, { op: 'create', object: { type: 'note', title: 'Заметка' } });
  let d = await drain(b, cursor, mine); cursor = d.cursor;
  assert.deepEqual(d.changes.map(c => [c.kind, c.objectId]), [['created', task.objectId]], 'чужая задача и заметка в дельту не попали');

  // Разные поля от одной версии объединяются, одно поле даёт ровно один конфликт, и ничьё значение не теряется.
  const patch = (fields: object, baseVersion: number) => ({ op: 'patch', objectId: task.objectId, baseVersion, patch: { fields } });
  const merged = await Promise.all([one(a, patch({ dueDate: '2027-01-20' }, 1)), one(b, patch({ status: 'doing' }, 1))]);
  assert.deepEqual(merged.map(r => r.ok), [true, true]);
  const raced = await Promise.all([one(a, patch({ dueDate: '2027-02-01' }, 3)), one(b, patch({ dueDate: '2027-02-10' }, 3))]);
  const [lost] = raced.filter(r => !r.ok); assert.equal(raced.filter(r => r.ok).length, 1); assert.equal(lost.error.code, 'VERSION_CONFLICT');
  const [c] = lost.error.details.conflicts; assert.equal(c.base, '2027-01-20'); assert.deepEqual([c.current, c.proposed].sort(), ['2027-02-01', '2027-02-10']);
  assert.ok((await one(b, patch({ dueDate: '2027-02-10' }, lost.error.details.currentVersion))).ok || c.current === '2027-02-10');
  assert.deepEqual((({ status, dueDate }) => [status, dueDate])((await a.call('query', { mode: 'get', projectId, id: task.objectId })).fields), ['doing', '2027-02-10']);

  d = await drain(b, cursor, mine); cursor = d.cursor;
  assert.ok(d.changes.every(x => x.kind === 'updated' && x.objectId === task.objectId && !x.object), 'пришли только изменённые поля');
  assert.equal(new Set(d.changes.map(x => x.eventId)).size, d.changes.length);

  // Переназначение убирает из выборки и добавляет в неё, удаление приходит отдельно.
  const now = (await a.call('query', { mode: 'get', projectId, id: task.objectId })).version;
  await one(a, patch({ assigneeId: aId }, now)); await one(a, { op: 'patch', objectId: other.objectId, baseVersion: 1, patch: { fields: { assigneeId: me } } }); await one(a, { op: 'delete', objectId: other.objectId, baseVersion: 2 });
  d = await drain(b, cursor, mine, 1); assert.deepEqual(d.changes.map(x => x.kind), ['removed', 'added', 'deleted']); assert.equal(d.changes[1].object.title, 'Чужая');
  assert.deepEqual((await drain(b, d.cursor, mine)).changes, []);
  await assert.rejects(b.call('sync', { projectId, cursor: d.cursor }), { code: 'VALIDATION' });
  await assert.rejects(a.call('sync', { projectId, cursor: d.cursor, filters: mine }), { code: 'VALIDATION' });

  // Двадцать правок от двух агентов сразу: читатель получает каждую ровно один раз и по порядку версий.
  const note = await one(a, { op: 'create', object: { type: 'note', title: 'Счёт' } });
  const from = (await b.call('query', { mode: 'list', projectId, filters: { ids: [note.objectId] } })).syncCursor;
  const writes = await Promise.all(Array.from({ length: 20 }, (_, i) => one(i % 2 ? a : b, { op: 'link', objectId: note.objectId, baseVersion: 1, relation: 'mentions', toId: task.objectId })));
  assert.ok(writes.every(r => r.ok)); assert.equal((await drain(b, from, { ids: [note.objectId] })).changes.length, 1, 'одинаковая связь сохраняется один раз');
  const made = await Promise.all(Array.from({ length: 20 }, (_, i) => one(i % 2 ? a : b, { op: 'create', object: { type: 'note', title: `Запись ${i}` } })));
  const seen = (await drain(b, everything, undefined, 7)).changes.filter(x => made.some(r => r.objectId === x.objectId));
  assert.deepEqual(seen.map(x => x.objectId).sort(), made.map(r => r.objectId).sort());
  await Promise.all([a, b].map(x => x.client.close()));
});

test('OAuth: повтор кода и refresh отзывает подключение, отключение действует сразу', async () => {
  const w = browser(); await app.access.createUser({ login: 'olga', name: 'Ольга', password: 'длинный-пароль-3' }); await w.call('POST', '/auth/login', { login: 'olga', password: 'длинный-пароль-3' });
  const mcp = (t: string) => fetch(`${origin}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
  const no = await mcp('zam_x'); assert.equal(no.status, 401); assert.match(no.headers.get('www-authenticate')!, /oauth-protected-resource\/mcp/);
  const o = await oauth(w), first = await o.tokens();
  // Приложение на компьютере при каждом входе слушает новый порт, а чужой адрес по-прежнему отклоняется.
  const reg = await (await fetch(`${origin}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://localhost:4100/callback', 'https://chatgpt.com/connector/oauth/abc'] }) })).json();
  const ask = async (redirect_uri: string) => (await fetch(`${origin}/oauth/authorize?${new URLSearchParams({ client_id: reg.client_id, redirect_uri, response_type: 'code', code_challenge: pkce().challenge, code_challenge_method: 'S256' })}`, { redirect: 'manual' })).status;
  assert.deepEqual(await Promise.all(['http://localhost:5200/callback', 'https://chatgpt.com/connector/oauth/abc', 'http://localhost:5200/other', 'https://chatgpt.com:8443/connector/oauth/abc', 'http://evil.example:4100/callback'].map(ask)), [303, 303, 400, 400, 400]);
  assert.equal((await mcp(first.access_token)).status, 200);
  const abort = new AbortController(), version = '2026-07-28', stream = await fetch(`${origin}/mcp`, { method: 'POST', signal: AbortSignal.any([abort.signal, AbortSignal.timeout(3000)]), headers: { Authorization: `Bearer ${first.access_token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Mcp-Protocol-Version': version, 'Mcp-Method': 'subscriptions/listen' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'subscriptions/listen', params: { notifications: { toolsListChanged: true }, _meta: { 'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientInfo': { name: 'x', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} } } }) });
  assert.equal(stream.status, 200); assert.ok((await stream.body!.getReader().read()).value!.length, 'подписка отвечает сразу, а не копится в буфере'); abort.abort();
  const next = await (await o.token({ grant_type: 'refresh_token', refresh_token: first.refresh_token })).json();
  assert.equal((await mcp(next.access_token)).status, 200);
  assert.equal((await o.token({ grant_type: 'refresh_token', refresh_token: first.refresh_token })).status, 400);
  assert.equal((await mcp(next.access_token)).status, 401, 'повтор refresh отозвал всё подключение');
  const p = await oauth(w), t = await p.tokens(); assert.equal((await p.token(p.grant)).status, 400); assert.equal((await mcp(t.access_token)).status, 401, 'повтор кода тоже');
  const q = await oauth(w), live = await q.tokens(), me = await w.call('GET', '/me'); assert.equal(me.connections.length, 1);
  await w.call('DELETE', `/me/connections/${me.connections[0].id}`); assert.equal((await mcp(live.access_token)).status, 401);
  for (const uri of ['http://evil.example/cb', 'javascript:alert(1)', 'https://a@b.example/']) assert.equal((await fetch(`${origin}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redirect_uris: [uri] }) })).status, 400, uri);
});

test('HTTP: чужой origin, размер, неизвестные поля, лимиты и журнал без секретов', async () => {
  const w = browser(); await app.access.createUser({ login: 'petr', name: 'Пётр', password: 'длинный-пароль-4' }); await w.call('POST', '/auth/login', { login: 'petr', password: 'длинный-пароль-4' });
  assert.equal((await w.raw('POST', '/api/v1/projects', { name: 'x', requestId: '1' }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await browser().raw('GET', '/api/v1/me')).status, 401);
  await assert.rejects(w.call('POST', '/projects', { name: 'x', requestId: '1', admin: true }), { status: 422 });
  assert.equal((await w.raw('POST', '/api/v1/query', { mode: 'search', text: 'a'.repeat(1_100_000) })).status, 413);
  await assert.rejects(w.call('POST', '/query', { mode: 'list', projectId: 'нет-такого' }), { status: 404 });
  const project = await w.call('POST', '/projects', { name: 'Личный', requestId: '2' }), invite = await w.call('POST', `/projects/${project.id}/invites`, { requestId: 'секрет' });
  assert.equal((await w.call('GET', `/projects/${project.id}/manifest`)).types.length, 7);
  await w.call('POST', '/query', { mode: 'search', text: 'тайный запрос' });
  let last = 0; for (let i = 0; i < 12; i++) last = (await w.raw('POST', '/api/v1/auth/login', { login: 'petr', password: 'x' })).status; assert.equal(last, 429);
  const journal = JSON.stringify(logs); for (const s of ['тайный запрос', 'длинный-пароль', new URL(invite.url).hash.slice(8), 'zam_']) assert.ok(!journal.includes(s), `в журнале не должно быть «${s}»`);
  assert.ok(logs.filter(e => e.op === 'POST /query' && e.status === 200).every(e => typeof e.ms === 'number' && typeof e.bytes === 'number' && e.traceId));
  assert.equal((await fetch(`${origin}/%2e%2e/package.json`)).status, 404);
  const { queue, ...ready } = await (await fetch(`${origin}/ready`)).json(); assert.deepEqual(ready, { database: true, storage: true, search: 'words' }); assert.equal(queue.failed, 0);
});

test('лимит входа считается по адресу, длинный курсор и неверный адрес обрабатываются', async () => {
  await app.access.createUser({ login: 'gleb', name: 'Глеб', password: 'длинный-пароль-5' });
  const from = (ip: string, path: string, body: unknown, headers = {}) => app.fetch(new Request(`${origin}/api/v1${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...headers }, body: JSON.stringify(body) }), { incoming: { socket: { remoteAddress: ip } } });
  const login = (ip: string, password = 'длинный-пароль-5', headers = {}) => from(ip, '/auth/login', { login: 'gleb', password }, headers).then(r => r.status);
  for (let i = 0; i < 301; i++) await from('10.0.0.1', '/invites/preview', { token: 'x'.repeat(43) });
  for (let i = 0; i < 11; i++) await login('2001:db8:1:2::1', 'x');
  assert.deepEqual([await login('10.0.0.1'), await login('10.0.0.2'), await login('2001:db8:1:2:ffff::9'), await login('2001:db8:1:3::1')], [429, 200, 429, 200]);
  assert.equal(await login('10.0.0.1', undefined, { 'X-Forwarded-For': '10.0.0.7' }), 429, 'без прокси заголовку не верим');
  const behind = await createApp({ db: app.db, publicUrl: origin, secret: 'k', filesDir: tmpdir(), embedder: null, proxied: true });
  const via = (chain: string) => behind.fetch(new Request(`${origin}/api/v1/invites/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Forwarded-For': chain }, body: JSON.stringify({ token: 'x'.repeat(43) }) })).then(r => r.status);
  for (let i = 0; i < 300; i++) await via('9.9.9.9');
  assert.deepEqual([await via('1.1.1.1, 9.9.9.9'), await via('9.9.9.9, 9.9.9.8')], [429, 410], 'за прокси считается адрес, который дописал он сам');
  const w = browser(); await w.call('POST', '/auth/login', { login: 'gleb', password: 'длинный-пароль-5' });
  const p = await w.call('POST', '/projects', { name: 'Длинный', preset: 'osp', requestId: '1' }), mode = { mode: 'list', projectId: p.id, view: 'startups', limit: 1 };
  await w.call('POST', `/projects/${p.id}/mutations`, { operations: [1, 2].map(i => ({ requestId: `${i}`, op: 'create', object: { type: 'startup', title: 'Ж'.repeat(299) + i } })) });
  const first = await w.call('POST', '/query', mode); assert.equal((await w.call('POST', '/query', { ...mode, cursor: first.nextCursor })).items.length, 1);
  assert.equal((await w.raw('GET', `/api/v1/projects/%E0%A4%A/manifest`)).status, 404);
  await assert.rejects(w.call('GET', `/projects/${p.id}/activity?cursor=${Buffer.from('99999999999').toString('base64url')}`), { status: 422 });
});

test('docs/openapi.json совпадает с контрактом', async () => {
  assert.deepEqual(JSON.parse(await readFile('docs/openapi.json', 'utf8')), JSON.parse(JSON.stringify(openapi())), 'выполните npm run openapi');
});

test('локальный исполнитель забирает назначенную задачу, пишет итог, отмечает отказ модели', async () => {
  const account = { login: 'worker.demo', password: 'локальный-пароль' };
  const ctx = { channel: 'web' as const, userId: (await app.access.createUser({ ...account, name: 'Оператор' })).id };
  const p = await app.createProject(ctx, { name: 'Тест узла', requestId: 'w' });
  const create = async (type: string, title: string) => {
    const {results:[r]} = await app.graph.mutate(ctx, p.id, [{op:'create', requestId:randomUUID(), object:{type,title,fields:{}}}], 'w');
    assert.ok(r.ok); return r.objectId;
  };
  const nodeId = await create('node', 'Редактор');
  await create('shared_context', 'Редполитика');
  const addJob = async () => {
    const objectId = await create('task', 'Напиши анонс');
    const { results: [r] } = await app.graph.mutate(ctx, p.id, [{op:'dispatch',requestId:randomUUID(),nodeId,baseVersion:1,objectId}], 'w');
    assert.ok(r.ok); return objectId;
  };
  const sent: string[] = [];
  const model: any = serve({ port:0, hostname:'127.0.0.1', fetch: async req => {
    sent.push(await req.text());
    return sent.length === 1 ? Response.json({choices:[{message:{content:'Итоговый текст'}}]}) : new Response(null,{status:503});
  } });
  await new Promise(done => model.listening ? done(null) : model.once('listening',done));
  try {
    const config = { PUBLIC_URL:origin, WORKER_LOGIN:account.login, WORKER_PASSWORD:account.password, WORKER_PROJECT:p.id, WORKER_NODE:nodeId,
      WORKER_MODEL_URL:'http://127.0.0.1:' + model.address().port + '/v1/chat/completions', WORKER_MODEL:'test' };
    const first = await addJob(), second = await addJob();
    assert.equal(await worker(config), 'done');
    assert.match(sent[0], /Редполитика/);
    assert.ok(!sent[0].includes(account.password));
    assert.equal((await app.graph.get(ctx,p.id,first)).fields.result,'Итоговый текст');
    assert.equal(await worker(config), 'blocked');
    assert.equal((await app.graph.get(ctx,p.id,second)).fields.status,'blocked');
    assert.equal(await worker(config), 'idle');
    assert.equal(sent.length, 2);
  } finally { model.closeAllConnections(); await new Promise(done => model.close(done)); }
});

let receiver: ReturnType<typeof import('@modelcontextprotocol/server/ext/events/node').nodeWebhookSender> = async () => ({
  status: 410,
  body: '',
});
test('MCP Events: colleague changes my deadline, authenticated subscriber reads latest task', async () => {
  const owner = browser(),
    member = browser();
  for (const [client, login] of [
    [owner, 'evowner'],
    [member, 'evmember'],
  ] as const) {
    const credentials = { login, password: 'long-pass-12345' };
    await app.access.createUser({ ...credentials, name: login });
    await client.call('POST', '/auth/login', credentials);
  }
  const { id: projectId } = await owner.call('POST', '/projects', { name: 'Сроки', preset: 'osp', requestId: 'deadline' });
  const access = (await (await oauth(member)).tokens()).access_token;
  const rpc = async (method: string, params: any = {}) => {
    const modernHeaders: Record<string, string> =
      method === 'server/discover' ? { 'MCP-Protocol-Version': '2026-07-28', 'MCP-Method': method } : {};
    const response = await fetch(origin + '/mcp', {
      method: 'POST',
      headers: {
        ...modernHeaders,
        Authorization: 'Bearer ' + access,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const raw = await response.text();
    return JSON.parse(
      raw.startsWith('{')
        ? raw
        : raw
            .split('\n')
            .find((l) => l.startsWith('data:'))!
            .slice(5),
    );
  };
  assert.ok(
    (await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } }))
      .result.capabilities.events,
  );
  const modern = await rpc('server/discover', {
    _meta: {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientCapabilities': {},
      'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
    },
  });
  assert.ok(modern.result?.capabilities.events, JSON.stringify(modern).slice(0, 320));
  const name = 'task.deadline_changed',
    key = randomBytes(32);
  assert.equal((await rpc('events/list')).result.events[0].name, name);
  const sub = {
    name,
    arguments: { projectId },
    delivery: { mode: 'webhook', url: 'https://example.org/callback', secret: 'whsec_' + key.toString('base64') },
  };
  assert.ok((await rpc('events/subscribe', sub)).error);
  const { url } = await owner.call('POST', '/projects/' + projectId + '/invites', { requestId: 'evinvite' });
  const { memberId } = await member.call('POST', '/invites/accept', { token: new URL(url).hash.slice(8) });
  const a = await agent((await (await oauth(owner)).tokens()).access_token),
    b = await agent(access);
  let failed = true,
    received = '',
    lastId = '',
    calls = 0;
  receiver = async ({ body, headers }) => {
    const msg = JSON.parse(body);
    const signature = createHmac('sha256', key)
      .update(headers['webhook-id'] + '.' + headers['webhook-timestamp'] + '.' + body)
      .digest('base64');
    if (headers['webhook-signature'] !== 'v1,' + signature) return { status: 401, body: '' };
    if (msg.type === 'verification') return { status: 200, body: JSON.stringify({ challenge: msg.challenge }) };
    calls++;
    if (lastId && lastId !== msg.eventId) return { status: 400, body: '' };
    lastId = msg.eventId;
    if (failed) {
      failed = false;
      return { status: 503, body: '' };
    }
    const task = await b.call('query', { mode: 'get', projectId: msg.data.projectId, id: msg.data.taskId });
    received = task.fields.dueDate;
    return { status: 204, body: '' };
  };
  assert.equal(
    (await rpc('events/subscribe', { ...sub, delivery: { ...sub.delivery, url: 'http://localhost' } })).error.code,
    -32602,
  );
  const subscribed = await rpc('events/subscribe', sub);
  assert.ok(subscribed.result?.id, JSON.stringify(subscribed));
  assert.equal((await rpc('events/subscribe', sub)).result.id, subscribed.result.id);
  const write = async (op: object) =>
    (await a.call('mutate', { projectId, operations: [{ requestId: randomUUID(), ...op }] })).results[0];
  const { objectId } = await write({
    op: 'create',
    object: { type: 'task', title: 'Демодень', fields: { assigneeId: memberId } },
  });
  await app.events.drain();
  assert.equal(calls, 0);
  const patch = async (baseVersion: number, dueDate: string) =>
    assert.ok((await write({ op: 'patch', objectId, baseVersion, patch: { fields: { dueDate } } })).ok);
  await patch(1, '2027-01-21');
  await app.events.drain();
  assert.equal(calls, 1);
  await app.db.query('update deadline_subscriptions set next_try=now()');
  await app.events.drain();
  assert.equal(received, '2027-01-21');
  const { secret, ...delivery } = sub.delivery;
  assert.deepEqual((await rpc('events/unsubscribe', { ...sub, delivery })).result, {});
  await patch(2, '2027-01-22');
  await app.events.drain();
  assert.equal(calls, 2);
  await rpc('events/subscribe', sub);
  await patch(3, '2027-01-23');
  await app.db.query(
    'update oauth_grants set revoked=true where id=(select grant_id from deadline_subscriptions where id=$1)',
    [subscribed.result.id],
  );
  await app.events.drain();
  assert.equal(calls, 2);
  assert.equal((await app.db.query('select 1 from deadline_subscriptions where id=$1', [subscribed.result.id])).length, 0);
  await a.client.close();
  await b.client.close();
});

test('MOST HTML: cookie-free pairing, approval, read scope and revocation', async () => {
  const owner = browser(), anon = browser();
  await owner.call('POST','/auth/signup',{login:'html-most-owner',name:'HTML owner',password:'пароль-для-теста'});
  const {id} = await owner.call('POST','/projects',{name:'HTML private project',requestId:'html-new'});
  const path = '/most/'+id;
  await owner.call('POST','/projects/'+id+'/mutations',{operations:[
    {requestId:'html-note',op:'create',object:{type:'note',title:'Привет, мир',fields:{body:'Проверка'}}},
    {requestId:'html-task',op:'create',object:{type:'task',title:'Сдать проект',fields:{status:'todo'}}}
  ]});
  const rawPair=await anon.raw('GET',path+'?html=pair&format=json');
  assert.match(rawPair.headers.get('content-type')!,/application\/json/);
  assert.match(rawPair.headers.get('cache-control')!,/no-store/);
  assert.match(rawPair.headers.get('x-robots-tag')!,/noindex/);
  const pending=await rawPair.json();
  assert.match(pending.code,/^\d{8}$/);
  assert.equal((await fetch(pending.nextUrl)).status,401);
  assert.equal((await owner.raw('POST',path+'/device',{action:'approve',code:pending.code})).status,200);
  const ready=await (await fetch(pending.nextUrl)).json();
  assert.equal(ready.state,'ready');
  assert.match(ready.draft.prefix,/\?draft=[a-f0-9-]+#$/);
  assert.match(ready.draft.rules.join(' '),/без Markdown/);
  assert.equal((await (await fetch(ready.continuation)).json()).action,'changes');
  assert.match(JSON.stringify(ready.result),/Привет, мир/);
  const pair = await anon.raw('GET',path+'?html=pair&nonce='+randomUUID());
  assert.equal(pair.status,200);
  assert.match(pair.headers.get('content-type')!,/text\/html/);
  assert.match(pair.headers.get('cache-control')!,/no-store/);
  assert.match(pair.headers.get('x-robots-tag')!,/noindex/);
  assert.equal(pair.headers.get('set-cookie'),null);
  const html = await pair.text();
  assert.ok(!html.includes('HTML private project'));
  const code = /Код подключения: (\d{8})/.exec(html)![1];
  const absolute = /href="([^"]+)"/.exec(html)![1];
  assert.equal(absolute, /<code>([^<]+)<\/code>/.exec(html)![1]);
  const url = new URL(absolute);
  assert.equal(url.origin,origin);
  assert.equal(url.pathname,path);
  assert.deepEqual([...url.searchParams.keys()], ['grant']);
  const href = url.pathname+url.search;
  const other = await (await anon.raw('GET',path+'?html=pair&nonce='+randomUUID())).text();
  const otherUrl = new URL(/href="([^"]+)"/.exec(other)![1]);
  assert.notEqual(otherUrl.href,absolute);
  assert.equal((await anon.raw('GET',href)).status,401);
  const approved = await owner.raw('POST',path+'/device',{action:'approve',code});
  assert.equal(approved.status,200);
  const overview = await fetch(absolute);
  assert.equal(overview.status,200);
  const body = await overview.text();
  assert.match(body,/HTML private project/);
  assert.match(body,/Ссылку открывает и сохраняет человек/);
  assert.match(body,/без Markdown/);
  assert.match(body,/Привет, мир/);
  assert.match(body,/Сдать проект/);
  assert.equal((await fetch(otherUrl)).status,401);
  assert.equal((await anon.raw('GET',href.replace('?grant=', '?html=read&grant='))).status,200);
  assert.equal((await anon.raw('GET',href+'&action=search&text=')).status,200);
  const status = await owner.raw('POST',path+'/device',{action:'status',code:(await approved.json()).pairingId});
  assert.equal((await status.json()).state,'connected');
  const read = await anon.raw('GET',href+'&action=context');
  assert.equal(read.status,200);
  assert.match(await read.text(),/HTML private project/);
  assert.equal((await anon.raw('GET',href+'&action=write')).status,403);
  assert.equal((await anon.raw('POST',href,{action:'write'})).status,405);
  assert.equal((await owner.raw('POST',path+'/device',{action:'revoke'})).status,200);
  assert.equal((await anon.raw('GET',href)).status,401);
});

test('MOST: negotiation, scopes, missed updates, duplicate writes, replay and revocation', async (t) => {
  const owner = browser(),
    peer = browser(),
    anon = browser();
  for (const [w, login] of [
    [owner, 'most-owner'],
    [peer, 'most-peer'],
  ] as const)
    await w.call('POST', '/auth/signup', { login, name: login, password: 'пароль-для-теста' });
  const { id } = await owner.call('POST', '/projects', { name: 'Секрет команды', requestId: 'new' });
  const path = '/most/' + id,
    device = path + '/device',
    JSONH = { Accept: 'application/json' };
  assert.equal((await anon.raw('GET', path, undefined, JSONH)).status, 401);
  assert.equal((await peer.raw('GET', path, undefined, JSONH)).status, 404);
  const html = await anon.raw('GET', path);
  assert.match(html.headers.get('Link')!, /service-desc/);
  assert.ok(!(await html.text()).includes('Секрет команды'));
  const { url } = await owner.call('POST', '/projects/' + id + '/invites', { requestId: 'invite' });
  await peer.call('POST', '/invites/accept', { token: new URL(url).hash.slice(8) });
  const first = await owner.raw('GET', path, undefined, { Accept: 'text/html;q=0.1,application/json' });
  const initial = await first.json();
  assert.equal(initial.protocol, 'MOST/1');
  const headers = { ...JSONH, 'Most-Cursor': initial.cursor, 'If-None-Match': first.headers.get('etag')! };
  assert.equal((await owner.raw('GET', path, undefined, headers)).status, 304);
  const wait = initial.actions.wait_for_team_event;
  const poll = (cursor:string, cookie=owner.cookie) => anon.raw('GET',wait.href+'&timeout=1',undefined,
    {cookie,...JSONH,'Most-Cursor':cursor});
  const idle = await (await poll(initial.cursor)).json();
  assert.equal(idle.idle,true);
  assert.equal(idle.cursor,initial.cursor);
  const link = initial.actions.write.href;
  const make = (requestId: string, title: string) => ({
    action: 'write',
    operations: [
      {
        requestId,
        op: 'create',
        object: { type: 'task', title, fields: { assigneeId: initial.project.selfMemberId } },
      },
    ],
  });
  const item = make('a', 'Выступление');
  assert.equal((await owner.raw('POST', link, item, { Origin: 'https://invalid.example' })).status, 403);
  const change = await (await peer.raw('POST', link, item)).json();
  const write = make('b', 'Слайды');
  const replay = await (await poll(idle.cursor)).json();
  assert.equal(replay.events[0].objectId, change.result.results[0].objectId);
  const result = await (await owner.raw('POST', link, write, headers)).json();
  assert.equal(result.events[0].objectId, change.result.results[0].objectId);
  const retry = await (await owner.raw('POST', link, write, headers)).json();
  assert.equal(result.result.results[0].objectId, retry.result.results[0].objectId);
  const current = await (await owner.raw('GET', path, undefined, headers)).json();
  assert.equal(current.result.items.length, 2);
  assert.equal(current.events.length, 2);
  const task = current.result.items[0];
  const edit = (status: string) => ({
    action: 'write',
    operations: [
      {
        requestId: randomUUID(),
        op: 'patch',
        objectId: task.id,
        baseVersion: task.version,
        patch: { fields: { status } },
      },
    ],
  });
  assert.equal((await (await peer.raw('POST', link, edit('done'))).json()).result.results[0].ok, true);
  const conflict = await (
    await owner.raw('POST', link, edit('doing'), { ...JSONH, 'Most-Cursor': current.cursor })
  ).json();
  assert.equal(conflict.result.results[0].error.code, 'VERSION_CONFLICT');
  assert.equal(conflict.events.length, 1);
  const pair = await anon.raw('POST', device, { action: 'pair' });
  const cookie = pair.headers.get('set-cookie')!.split(';')[0];
  const { code } = await pair.json();
  const approve = () => owner.raw('POST', device, { action: 'approve', code });
  const approved = await approve();
  assert.equal(approved.status, 200);
  const {pairingId} = await approved.json();
  const status = async (w=owner) => (await (await w.raw('POST',device,{action:'status',code:pairingId})).json()).state;
  assert.equal(await status(), 'waiting');
  assert.equal(await status(peer), 'expired');
  const activationCount = () => logs.filter(e=>e.op==='most.activated').length;
  const baseline = activationCount();
  await anon.raw('GET', path + '?action=context',undefined,{...JSONH,cookie});
  assert.equal(await status(), 'waiting');
  assert.equal((await anon.raw('POST',path,{action:'write',operations:[{
    op:'delete',objectId:task.id,baseVersion:task.version,requestId:randomUUID()
  }]},{...JSONH,cookie})).status,403);
  assert.equal((await approve()).status, 422);
  assert.equal((await anon.raw('GET', '/api/v1/me', undefined, { cookie })).status, 401);
  assert.equal((await anon.raw('GET', path, undefined, { ...JSONH, cookie })).status, 200);
  await anon.raw('GET', path, undefined, {...JSONH,cookie});
  assert.equal(await status(), 'connected');
  assert.equal(activationCount(), baseline+1);
  assert.ok(Number(logs.find(e=>e.op==='most.activated')?.ttvMs)>=0);
  const sse = await anon.raw('GET', path, undefined, {
    cookie,
    Accept: 'text/event-stream',
    'Last-Event-ID': current.cursor,
  });
  const reader = sse.body!.getReader(),
    decoder = new TextDecoder();
  const read = async () => decoder.decode((await reader.read()).value);
  assert.match(await read(), /event: changes/);
  await peer.raw('POST', link, make('followup', 'Новая задача'));
  assert.match(await read(), /Новая задача/);
  const last = await (await anon.raw('GET',path,undefined,{cookie,...JSONH})).json();
  const waiting = poll(last.cursor,cookie);
  await new Promise(resolve=>setTimeout(resolve,100));
  await owner.raw('POST', device, { action: 'revoke' });
  assert.equal((await waiting).status,401);
  assert.match(await read(), /unavailable/);
  assert.equal(await status(), 'expired');
  await reader.cancel();
  assert.equal((await anon.raw('GET', path, undefined, { ...JSONH, cookie })).status, 401);
  const access = (await (await oauth(owner)).tokens()).access_token;
  const client = new Client({ name: 'most', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(origin + path), {
      requestInit: { headers: { Authorization: 'Bearer ' + access, 'Most-Cursor': current.cursor } },
    }),
  );
  assert.ok((await client.listTools()).tools.some((t) => t.name === 'query'));
  const rpc = await client.callTool({ name: 'query', arguments: { projectId: id, mode: 'list' } });
  assert.ok((rpc.structuredContent as any).most.events.length >= 2);
  const map = await client.callTool({name:'query',arguments:{projectId:id,mode:'graph'}});
  assert.ok((map.structuredContent as any).items.some((x:any)=>x.id===task.id));
  const outside = await client.callTool({ name:'projects', arguments:{projectId:id,op:'list'} });
  assert.equal(outside.isError,true);
  const other = await owner.call('POST','/projects',{name:'Второй проект',requestId:'second'});
  const stale = await anon.raw('POST',device,{action:'pair'});
  const staleCode = (await stale.json()).code;
  await app.db.query("update most_devices set expires_at=now() where project_id=$1 and member_id is null",[id]);
  assert.equal((await owner.raw('POST',device,{action:'approve',code:staleCode})).status,422);
  const second = await anon.raw('POST',device,{action:'pair'});
  const nextCookie = second.headers.get('set-cookie')!.split(';')[0];
  await owner.raw('POST',device,{action:'approve',code:(await second.json()).code});
  const readNext = (url:string) => anon.raw('GET',url,undefined,{...JSONH,cookie:nextCookie});
  assert.equal((await readNext('/most/'+other.id)).status,401);
  assert.equal((await readNext(path)).status,200);
  await t.test('MOST single URL: session-bound, repeatable, read-only and revocable', async () => {
    const anon=browser();
    const {id}=await owner.call('POST','/projects',{name:'Private single link',requestId:'one'});
    const {url}=await owner.call('POST','/projects/'+id+'/invites',{requestId:'peer'});
    await peer.call('POST','/invites/accept',{token:new URL(url).hash.slice(8)});
    const path='/most/'+id, device=path+'/device';
    const issue=async()=> (await (await owner.raw('POST',device,{action:'issue'})).json()).nonce;
    const nonce=await issue(), href=path+'?access='+nonce;
    assert.notEqual(nonce,await issue());
    const connect = path+'?connect='+nonce, project = path+'?project='+nonce;
    // A client may batch both pages before it shows the code.
    const started = Date.now();
    const [codePage,early] = await Promise.all([anon.raw('GET',connect),anon.raw('GET',project)]);
    assert.equal(early.status,202);
    assert.ok(Date.now()-started >= 11500 && Date.now()-started < 20000);
    assert.match(early.headers.get('cache-control')!,/no-store/);
    const waiting = await early.text();
    assert.doesNotMatch(waiting,/Код подключения:|Private single link/);
    assert.match(await codePage.text(),/Код подключения:/);
    const retry = new URL(/href="([^"]+)"/.exec(waiting)![1].replaceAll('&amp;','&'));
    assert.equal(retry.origin,origin);
    assert.ok(retry.searchParams.has('retry'));
    const first=await anon.raw('GET',href);
    assert.match(first.headers.get('cache-control')!,/no-store/);
    const html=await first.text();
    assert.doesNotMatch(html,/Private single link/);
    const code=/Код подключения: (\d{8})/.exec(html)![1];
    assert.equal(await (await anon.raw('GET',href)).text(),html);
    assert.ok((await (await anon.raw('GET',connect)).text()).includes(code));
    let returned = false;
    const held = anon.raw('GET',project).then(r=>{ returned=true; return r; });
    await new Promise(resolve=>setTimeout(resolve,250));
    assert.equal((await peer.raw('POST',device,{action:'approve',code})).status,422);
    assert.equal(returned,false);
    assert.equal((await owner.raw('POST',device,{action:'approve',code})).status,200);
    const resumed = await held;
    assert.equal(resumed.status,200);
    assert.match(await resumed.text(),/Private single link/);
    assert.match(await (await fetch(retry)).text(),/Private single link/);
    assert.equal((await anon.raw('GET',connect)).status,410);
    assert.match(await (await anon.raw('GET',project)).text(),/Private single link/);
    for(const suffix of ['', '&refresh=1']) {
      const read=await anon.raw('GET',href+suffix);
      assert.equal(read.status,200);
      assert.match(await read.text(),/Private single link/);
    }
    assert.equal((await anon.raw('GET',href+'&action=write')).status,403);
    await owner.raw('POST',device,{action:'revoke'});
    assert.equal((await anon.raw('GET',href)).status,401);
    assert.equal((await anon.raw('GET',project)).status,401);
  });
  await owner.call('POST','/auth/logout');
  assert.equal((await readNext(path)).status,401);
  await client.close();
});

test('MOST draft: session-bound review, member attribution, replay, conflict and revocation', async () => {
  const owner=browser(), member=browser(), anon=browser();
  for (const [client,login] of [[owner,'draft-owner'],[member,'draft-member']] as const) {
    const password='пароль-для-теста';
    await app.access.createUser({login,name:login,password});
    await client.call('POST','/auth/login',{login,password});
  }
  const {id}=await owner.call('POST','/projects',{name:'Черновики',requestId:'new'});
  const path='/most/'+id, device=path+'/device';
  const invite=await owner.call('POST','/projects/'+id+'/invites',{requestId:'invite'});
  await member.call('POST','/invites/accept',{token:new URL(invite.url).hash.slice(8)});
  const {nonce}=await (await member.raw('POST',device,{action:'issue'})).json();
  const page=await (await anon.raw('GET',path+'?connect='+nonce)).text();
  const code=/Код подключения: (\d{8})/.exec(page)![1];
  const {pairingId}=await (await member.raw('POST',device,{action:'approve',code})).json();
  const overview=await (await anon.raw('GET',path+'?project='+nonce)).text();
  const url=path+'?draft='+pairingId;
  assert.ok(overview.includes(origin+url+'#'));
  const draft={type:'task',title:'Проверить МОСТ',text:'Привет, мир & + #'};
  const save={action:'save',draft};
  assert.equal((await anon.raw('GET',url)).status,200);
  assert.equal((await anon.raw('POST',url,save)).status,401);
  assert.equal((await owner.raw('POST',url,save)).status,403);
  assert.equal((await member.raw('POST',url,save,{Origin:'https://example.org'})).status,403);
  for (const extra of [{role:'owner'},{type:'node'},{userId:randomUUID()}])
    assert.equal((await member.raw('POST',url,{...save,draft:{...draft,...extra}})).status,422);
  const preview=await (await member.raw('POST',url,{action:'preview',draft})).json();
  assert.equal(preview.actor.role,'member');
  assert.equal(preview.change.fields.description,draft.text);
  const rows=()=>app.db.query('select o.*,m.role from objects o join memberships m on m.id=o.updated_by where o.project_id=$1 and o.title=$2',[id,draft.title]);
  assert.equal((await rows()).length,0);
  const saved=await (await member.raw('POST',url,save)).json();
  assert.equal(saved.ok,true);
  assert.deepEqual(await (await member.raw('POST',url,save)).json(),saved);
  assert.equal((await rows()).length,1);
  assert.equal((await rows())[0].role,'member');
  const patch={type:'task',id:saved.objectId,version:String(saved.version),status:'done'};
  assert.equal((await member.raw('POST',url,{action:'save',draft:patch})).status,200);
  assert.equal((await rows())[0].fields.status,'done');
  assert.equal((await member.raw('POST',url,{action:'preview',draft:patch})).status,409);
  const note={type:'note',title:'Решение',text:'Согласовано'};
  assert.equal((await member.raw('POST',url,{action:'preview',draft:note})).status,200);
  await member.raw('POST',device,{action:'revoke'});
  assert.equal((await member.raw('POST',url,{action:'save',draft:note})).status,403);
});

test('MOST public reader diagnostics are fresh and never issue credentials',async()=>{
  const rules=await fetch(origin+'/robots.txt');
  assert.equal(rules.status,200);
  assert.match(rules.headers.get('content-type')!,/text\/plain/);
  assert.match(await rules.text(),/Allow: \//);
  const a=await fetch(origin+'/most-check?grant=ignored');
  const html=await a.text();
  assert.equal(a.status,200);
  assert.equal(a.headers.get('set-cookie'),null);
  assert.match(a.headers.get('cache-control')!,/no-store/);
  assert.doesNotMatch(html,/ignored|grant=|Код подключения:/);
  assert.notEqual(html,await (await fetch(origin+'/most-check')).text());
  assert.equal(await (await fetch(origin+'/most-check',{method:'HEAD'})).text(),'');
});

test('MOST snapshot: private export without a read credential, local draft, session and revocation',async()=>{
  const owner=browser(),peer=browser(),anon=browser();
  const auth={login:'snapshot-owner',password:'пароль-для-теста'};
  await app.access.createUser({...auth,name:'Snapshot'}); await owner.call('POST','/auth/login',auth);
  await peer.call('POST','/auth/login',auth);
  const {id}=await owner.call('POST','/projects',{name:'Закрытый проект',requestId:'snapshot'});
  const path='/most/'+id;
  const snapshot=(who:ReturnType<typeof browser>)=>who.raw('POST',path+'/device',{action:'snapshot'});
  assert.equal((await snapshot(anon)).status,401);
  assert.equal((await owner.raw('POST',path+'/device',{action:'snapshot'},{Origin:'https://example.org'})).status,403);
  const res=await snapshot(owner);
  assert.equal(res.status,200);
  assert.match(res.headers.get('cache-control')!,/no-store/);
  const {prompt,count}=await res.json();
  assert.equal(count,0);
  assert.match(prompt,/Закрытый проект/);
  assert.doesNotMatch(prompt,/[?&](connect|project|grant|access)=/);
  const ref=/[?]draft=([a-f0-9-]+)#/.exec(prompt)![1];
  const draft=path+'?draft='+ref;
  const save={action:'save',draft:{type:'task',title:'Привет, Алиса'}};
  assert.equal((await peer.raw('POST',draft,save)).status,403);
  assert.equal((await anon.raw('GET',path+'?grant='+ref)).status,401);
  assert.equal((await owner.raw('POST',draft,save)).status,200);
  const fresh=await (await snapshot(owner)).json();
  assert.equal(fresh.count,1);
  assert.match(fresh.prompt,/Привет, Алиса/);
  await owner.raw('POST',path+'/device',{action:'revoke'});
  assert.equal((await owner.raw('POST',draft,save)).status,403);
});
