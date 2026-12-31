import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { secret, sha } from '../src/access.ts';
import { createApp } from '../src/app.ts';
import { jiraFleet } from '../src/jira.ts';
import { jiraEndpoints } from '../src/jira-contract.ts';
import { code, setup } from './helpers.ts';

const origin = 'http://localhost:3000';
const scenarioId = 'case-21436-eqeqeq-typeof-autofix';
const repository = 'eslint/eslint';

test('Jira Fleet · привязка к одному проекту, отдельная авторизация, обновление задачи без дублей', async t => {
  const h = await setup();
  t.after(h.close);
  const { graph, anna, boris, stranger, projectId } = h;
  const panel = 'https://fleet.example.org', admin = secret(), session = secret(), sensitive = secret();
  const env = { ZAMYSEL_JAI_PROJECT_ID: projectId, ZAMYSEL_JAI_URL: panel, ZAMYSEL_JAI_ADMIN_TOKEN: admin };
  const old = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const filesDir = await mkdtemp(join(tmpdir(), 'jai-404-'));
  const app = await createApp({ db: h.db, publicUrl: origin, secret: 'test', filesDir, embedder: null });
  t.after(async () => {
    for (const [k,v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await app.files.stop();
    await rm(filesDir, { recursive: true, force: true });
  });
  const cookies = new Map<string, string>();
  async function call(ctx: typeof anna, body?: object, expected = 200, project = projectId) {
    if (!cookies.has(ctx.userId)) cookies.set(ctx.userId, await app.access.openSession(ctx.userId));
    const method = body === undefined ? 'GET' : 'POST';
    const response = await app.fetch(new Request(origin + '/api/v1/projects/' + project + '/jira', {
      method, headers: { origin, 'content-type': 'application/json', cookie: 'zamysel_session=' + cookies.get(ctx.userId) },
      body: body && JSON.stringify(body),
    }));
    const raw = await response.text();
    for (const key of [admin, session, sensitive]) assert.ok(!raw.includes(key), 'Секрет попал в ответ API');
    assert.equal(response.status, expected, raw);
    assert.equal(response.headers.get('set-cookie'), null);
    const data = JSON.parse(raw);
    if (expected === 200) jiraEndpoints[(method + ' /projects/{projectId}/jira') as keyof typeof jiraEndpoints].response.parse(data);
    return data;
  }
  const jobId = '1234abcdef123456';
  const job = {
    id: jobId, scenarioId, ticket: { key: 'BUG-1', title: 'Проверить правило', body: sensitive },
    tools: ['node'], sourceRepository: repository, status: 'queued', nodeId: null, draft: false,
    createdAt: new Date().toISOString(), demo: true, claim: sensitive, result: { private: sensitive },
  };
  const dashboard = { accounts: [{ key: sensitive }], secrets: [{ value: sensitive }], sourceRepository: repository,
    openJobs: 1, nodes: [], jobs: [job], scenarios: [], jiraConfigured: true, jevConfigured: false, toolNames: {}, agentNames: {} };
  let logins = 0, submissions = 0, expired = false;
  const requests = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, 'error');
    const req = new Request(url, init);
    assert.equal(new URL(url).origin, panel);
    assert.equal(req.headers.get('origin'), panel);
    if (url === panel + '/api/login') {
      logins++;
      assert.equal(req.headers.get('cookie'), null);
      assert.deepEqual(await req.json(), { token: admin });
      return Response.json({}, { headers: { 'set-cookie': 'jai_session=' + session + '; HttpOnly; Secure; Path=/' } });
    }
    assert.equal(req.headers.get('cookie'), 'jai_session=' + session);
    if (expired) { expired = false; return Response.json({}, { status: 401 }); }
    if (url.startsWith(panel + '/api/dashboard')) return Response.json(dashboard);
    if (url === panel + '/api/jobs') {
      submissions++;
      assert.deepEqual(await req.json(), { scenarioId, expectedSourceRepository: repository, issueKey: 'BUG-1' });
      return Response.json({ error: sensitive }, { status: 502 });
    }
    if (url.endsWith('/patch')) return new Response('patch content');
    throw new Error('Незапланированный запрос');
  });
  const second = await h.access.createProject(anna, { name: 'Другой проект', requestId: 'other' });
  assert.deepEqual(await call(anna, undefined, 200, second.id), { configured: false });
  await call(anna, { action: 'open' }, 409, second.id);
  await call(boris, undefined, 403);
  await call(boris, { action: 'cancel', jobId }, 403);
  await call(stranger, {}, 422);
  await call(stranger, { action: 'open' }, 404);
  await call(anna, { action: 'route', jobId: '../login' }, 422);
  await call(anna, { action: 'submit', scenarioId, expectedSourceRepository: repository, publishDemo: true }, 422);
  for (const address of ['http://fleet.example.org', panel + '/admin', 'https://user@fleet.example.org', origin]) {
    const bridge = jiraFleet(graph, origin, { ...env, ZAMYSEL_JAI_URL: address });
    await assert.rejects(bridge.dashboard(anna, projectId), code('JIRA_CONFIG'));
  }
  assert.equal(requests.mock.callCount(), 0);
  assert.deepEqual(await call(anna, { action: 'open', jobId }), { url: panel + '/#jobs/' + jobId });
  const first = await Promise.all([call(anna), call(anna)]);
  assert.equal(logins, 1);
  assert.equal(first[0].jobs[0].ticket.key, job.ticket.key);
  expired = true;
  assert.deepEqual(await call(anna, { action: 'artifact', kind: 'patch', jobId }), { content: 'patch content' });
  assert.equal(logins, 2);
  await call(anna, { action: 'submit', scenarioId, expectedSourceRepository: repository, issueKey: 'BUG-1' }, 502);
  assert.equal(submissions, 1);
  const idea = await h.create(anna, 'startup', 'Идея');
  const save = () => call(anna, { action: 'import', jobId, aboutId: idea.objectId });
  const saved = await save();
  const task = await graph.get(boris, projectId, saved.objectId);
  assert.equal(task.fields.status, 'todo');
  assert.equal(task.sources[0].externalId, jobId);
  assert.deepEqual(task.links.map(l => [l.relation, l.toId]), [['about', idea.objectId]]);
  assert.ok(!JSON.stringify(task).includes(sensitive));
  assert.deepEqual(await save(), saved);
  Object.assign(job, { status: 'verified', draft: true, result: { checks: [{ name: 'Regression', phase: 'after', status: 'verified' }] } });
  assert.deepEqual(await save(), { objectId: saved.objectId, version: 2 });
  const done = await graph.get(boris, projectId, saved.objectId);
  assert.equal(done.fields.status, 'done');
  assert.match(String(done.fields.result), /Regression/);
  await h.ok(boris, { op: 'patch', objectId: saved.objectId, baseVersion: 2, patch: { fields: { result: 'Ручная проверка' } } });
  job.status = 'failed';
  await call(anna, { action: 'import', jobId }, 409);
  assert.equal((await graph.get(anna, projectId, saved.objectId)).fields.result, 'Ручная проверка');
});

// Не требует Jira, Docker, GitHub или моделей. Укажите путь к клону b0e2c04 с npm ci.
test('Jira Fleet · настоящая панель, две ноды, параллельные назначения, получение патча', {
  skip: !process.env.JAI_TEST_ROOT,
}, async t => {
  const root = resolve(process.env.JAI_TEST_ROOT!);
  const load = (file: string) => import(pathToFileURL(join(root, 'src', file)).href);
  const { loadConfig } = await load('config.js');
  const { createFleetServer } = await load('fleet/server.js');
  const runtime = await mkdtemp(join(tmpdir(), 'jai-fleet-'));
  const token = secret();
  const config = loadConfig({ root, env: { JAI_ADMIN_TOKEN: token, JAI_RUNTIME_ROOT: runtime } });
  config.server = { host: '127.0.0.1', port: 0 };
  const server = await createFleetServer(config);
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    await rm(runtime, { recursive: true, force: true });
  });
  const panel = 'http://127.0.0.1:' + server.address().port;
  const h = await setup();
  t.after(h.close);
  const { anna, projectId } = h;
  const jira = jiraFleet(h.graph, origin, { ZAMYSEL_JAI_ADMIN_TOKEN: token, ZAMYSEL_JAI_PROJECT_ID: projectId, ZAMYSEL_JAI_URL: panel });
  const action = (input: unknown): Promise<any> => jira.act(anna, projectId, jiraEndpoints['POST /projects/{projectId}/jira'].body.parse(input));
  const post = (path: string, body: object, headers = {}) => fetch(panel + '/api/' + path, { method: 'POST',
    headers: { 'content-type': 'application/json', origin: panel, ...headers }, body: JSON.stringify(body) });
  const { url } = await action({ action: 'open' });
  const code = new URL(url).hash.slice('#login/'.length);
  const login = await post('login', { code });
  assert.equal(login.status, 200);
  assert.equal((await post('login', { code })).status, 401);
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const provision = async (name: string) => {
    const { id } = await (await post('nodes', { name, template: 'general' }, { cookie })).json();
    const pair = await (await post('nodes/' + id + '/pairing', {}, { cookie })).json();
    const credential = secret(), path = 'worker/' + id + '/';
    assert.equal((await post(path + 'pair', { code: pair.code, credential })).status, 200);
    const request = async (op: string, body: object) => {
      const result = await post(path + op, body, { authorization: 'Bearer ' + credential });
      assert.equal(result.status, 200);
      return result.json();
    };
    return { id, request };
  };
  const [a, b] = await Promise.all([provision('First'), provision('Second')]);
  const start = () => action({ action: 'submit', scenarioId, expectedSourceRepository: repository });
  const jobs = await Promise.all([start(), start()]);
  const view = await jira.dashboard(anna, projectId);
  assert.ok(view.configured);
  assert.equal(view.nodes.length, 2);
  assert.equal(new Set(view.jobs.map(j => j.nodeId)).size, 2);
  await action({ action: 'route', jobId: jobs[0].id, nodeId: view.jobs.find(j => j.id === jobs[0].id)!.nodeId });
  const [claimA, claimB] = await Promise.all([a, b].map(n => n.request('poll', { tools: ['node'] })));
  assert.notEqual(claimA.job.id, claimB.job.id);
  const progress = await jira.dashboard(anna, projectId);
  assert.ok(progress.configured);
  assert.deepEqual(progress.jobs.map(j => j.status), ['running', 'running']);
  const patch = 'demo patch';
  await a.request('complete', { id: claimA.job.id, claim: claimA.job.claim, status: 'verified',
    summary: { runId: 'fixture', baseSha: 'a'.repeat(40), patchDigest: sha(patch) }, body: 'draft', patch });
  const jobId = claimA.job.id;
  assert.deepEqual(await action({ action: 'artifact', jobId, kind: 'patch' }), { content: patch });
  assert.equal(JSON.parse((await action({ action: 'artifact', jobId, kind: 'swebench' })).content).model_patch, patch);
  const { objectId } = await action({ action: 'import', jobId });
  assert.equal((await h.graph.get(anna, projectId, objectId)).fields.status, 'done');
  assert.deepEqual(await action({ action: 'pause', nodeId: a.id }), { paused: true });
  const extra = await start();
  await action({ action: 'cancel', jobId: extra.id });
  const after = await jira.dashboard(anna, projectId);
  assert.ok(after.configured);
  assert.equal(after.jobs.find(j => j.id === extra.id)?.status, 'cancelled');
});
