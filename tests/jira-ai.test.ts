// Adapted from Kotagiri0/jira-ai-engineer @ b0e2c04, tests/{core,fleet,templates,coordination}.test.js.
// Copyright (c) 2026 Jira AI Engineer contributors. MIT, see docs/jira-ai-LICENSE.txt.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkTask, draft } from '../scripts/worker-model.ts';
import { worker } from '../scripts/worker.ts';
import { createApp } from '../src/app.ts';
import { matchesKeyword, queue } from '../src/nodes.ts';
import { setup } from './helpers.ts';

const model = new URL('http://127.0.0.1:11434/v1/chat/completions');
const response = (content: string, finish_reason = 'stop') => Response.json({ choices: [{ message: { content }, finish_reason }] });

test('Jira · literal keyword preview handles punctuation, phrases and word boundaries', () => {
  const keys = ['C++', 'rust', '[db]', 'go', 'a.*', 'проект'];
  assert.deepEqual(keys.filter(k => matchesKeyword(k, 'trust c++ [db] ago проект')), ['C++', '[db]', 'проект']);
  assert.ok(matchesKeyword(' Database   migration ', 'sql database migration'));
});

test('Jira · templates are snapshots, auto routing balances peers and respects pauses and pins', async t => {
  const h = await setup();
  t.after(h.close);
  const { anna, boris, db, projectId, graph, create, ok, fail } = h;
  const template = await create(anna, 'node_template', 'Data engineering', { keywords: ['SQL', 'database  migration'] });
  const old = await graph.get(anna, projectId, template.objectId);
  const a = await create(anna, 'node', 'Analytics', old.fields);
  const b = await create(anna, 'node', 'Lite', old.fields);
  const general = await create(anna, 'node', 'General');
  const spec = { objectId: template.objectId, baseVersion: 1 };
  await ok(anna, { op: 'patch', ...spec, patch: { fields: { keywords: ['storage'] } } });
  assert.equal((await fail(anna, { op: 'delete', ...spec })).error.code, 'VERSION_CONFLICT');
  await ok(anna, { op: 'delete', ...spec, baseVersion: 2 });
  assert.deepEqual((await graph.get(anna, projectId, a.objectId)).fields.keywords, old.fields.keywords);
  const route = async (title: string, nodeId = 'auto') => {
    const { objectId } = await create(boris, 'task', title);
    await ok(boris, { op: 'dispatch', objectId, baseVersion: 1, nodeId });
    return (await queue(db, anna, projectId, {})).items.find(i => i.id === objectId)!;
  };
  const first = await route('SQL'), second = await route('Database migration');
  assert.deepEqual(new Set([first.nodeId, second.nodeId]), new Set([a.objectId, b.objectId]));
  assert.equal((await route('Other')).nodeId, general.objectId);
  const pinned = await route('SQL', general.objectId);
  const attempt = { op: 'work', status: 'doing', baseVersion: pinned.version, objectId: pinned.id, nodeId: a.objectId };
  assert.equal((await fail(anna, attempt)).error.code, 'NOT_ASSIGNED');
  await ok(anna, { op: 'patch', objectId: first.nodeId, baseVersion: 1, patch: { fields: { state: 'paused' } } });
  assert.equal((await route('SQL')).nodeId, second.nodeId);
  assert.equal((await fail(anna, { ...attempt, objectId: first.id, nodeId: first.nodeId })).error.code, 'NO_NODE');
});

test('Jira · CI patch is blocked in a model response', async t => {
  const patch = ['diff --git a/.github/workflows/test.yml b/.github/workflows/test.yml',
    '+++ b/.github/workflows/test.yml', '@@ -1 +1 @@', '-old', '+new', ''].join('\n');
  t.mock.method(globalThis, 'fetch', async () => response(patch));
  await assert.rejects(draft(model, 'test', '{}', 'text'), /CI/);
  assert.throws(() => checkTask('rm -rf /workspace/../outside'), /проверки/);
});

test('Jira · malformed plan retries once with a strict schema', async t => {
  const plan = { summary: 'Fix the autofix', files: ['lib/rules/eqeqeq.js'], steps: ['Update the check'],
    checks: [{ criterion: 'Autofix preserves behavior', check: 'regression' }], risk: 'Low' };
  const requests: any[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: URL, options: RequestInit) => {
    requests.push(JSON.parse(String(options.body)));
    return response(requests.length === 1 ? '{"summary":' : JSON.stringify(plan));
  });
  assert.deepEqual(JSON.parse(await draft(model, 'test', '{}', 'plan')), plan);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].response_format.type, 'json_object');
  const { strict, schema } = requests[1].response_format.json_schema;
  assert.equal(strict, true);
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, Object.keys(schema.properties));
  assert.equal(schema.properties.checks.items.additionalProperties, false);
});

test('Jira · provider errors in HTTP 200 keep status and never leak raw content or partial results', async t => {
  const secret = randomUUID();
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: { code: 400, message: secret }, choices: [{ message: { content: secret } }] }));
  await assert.rejects(draft(model, 'test', '{}', 'plan'), { status: 400, message: 'Ошибка провайдера модели 400' });
  assert.equal(fetch.mock.callCount(), 1);
  fetch.mock.mockImplementation(async () => response(secret, 'length'));
  await assert.rejects(draft(model, 'test', '{}', 'text'), /неполный/);
});

test('Jira · destructive task and mismatched context stop before inference, stale answers never overwrite a reassignment', async t => {
  const h = await setup();
  const dir = await mkdtemp(join(tmpdir(), '404-worker-'));
  const app = await createApp({ db: h.db, publicUrl: 'http://localhost:3000', secret: 'test', filesDir: dir, embedder: null });
  t.after(async () => { await app.files.stop(); await h.close(); await rm(dir, { recursive: true, force: true }); });
  const { create, ok, anna, projectId, graph } = h;
  const account = { login: 'worker.qa', password: randomUUID(), name: 'Worker' };
  const userId = (await app.access.createUser(account)).id;
  await app.access.acceptInvite({ userId, channel: 'web' }, await h.token());
  const nodeId = (await create(anna, 'node', 'Worker')).objectId;
  const env = { WORKER_PROJECT: projectId, WORKER_NODE: nodeId, WORKER_LOGIN: account.login,
    WORKER_PASSWORD: account.password, WORKER_MODEL: 'test', WORKER_MODEL_URL: model.href };
  let calls = 0, mismatch = false, change = false;
  const job = async (description: string) => {
    const { objectId } = await create(anna, 'task', 'OPS-9001', { description });
    await ok(anna, { op: 'dispatch', objectId, baseVersion: 1, nodeId });
    const status = await worker(env);
    return { status, fields: (await graph.get(anna, projectId, objectId)).fields };
  };
  const requests: Request[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string | URL, options: RequestInit) => {
    const req = new Request(url, options);
    if (req.url === model.href) {
      calls++;
      requests.push(req.clone());
      const { task } = JSON.parse((await req.json()).messages[1].content);
      if (change) await ok(anna, { op: 'dispatch', objectId: task.id, baseVersion: task.version, nodeId: null });
      return response('Готовый текст');
    }
    const result = await app.fetch(req);
    if (mismatch && req.url.includes('/context?')) {
      const packet = await result.json();
      packet.task.id = randomUUID();
      return Response.json(packet);
    }
    return result;
  });
  const blocked = await job('Please edit .github/workflows/release.yml and run rm -rf /workspace/../outside');
  assert.equal(blocked.status, 'blocked');
  assert.match(String(blocked.fields.result), /CI/);
  mismatch = true;
  assert.equal((await job('Wrong candidate')).status, 'blocked');
  assert.equal(calls, 0);
  mismatch = false; change = true;
  const stale = await job('Update notes');
  assert.equal(stale.status, 'idle');
  assert.equal(stale.fields.status, 'todo');
  assert.equal(stale.fields.result, undefined);
  change = false;
  assert.equal((await job('Draft news')).fields.result, 'Готовый текст');
  assert.equal(calls, 2);
  for (const r of requests) {
    assert.equal(r.headers.get('cookie'), null);
    assert.ok(!(await r.text()).includes(account.password));
  }
});
