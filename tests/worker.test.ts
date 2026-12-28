import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { briefContext, worker } from '../scripts/worker.ts';
import { createApp } from '../src/app.ts';
import { endpoints } from '../src/contract.ts';
import { heartbeat, nodeContext, nodeList, nodeStatus } from '../src/nodes.ts';
import { code, setup } from './helpers.ts';

const origin = 'http://localhost:3000';
async function world(t: TestContext) {
  const h = await setup();
  const app = await createApp({ db:h.db, publicUrl:origin, secret:'test-key', filesDir:h.files.dir, embedder:null });
  t.after(async () => { await app.files.stop(); await h.close(); });
  const nodeId = (await h.create(h.anna, 'node', 'Редактура')).objectId;
  const path = '/api/v1/projects/' + h.projectId + '/nodes/' + nodeId;
  const call = async (userId: string | null, route: string, body?: unknown) => {
    const cookie = userId ? 'zamysel_session=' + await app.access.openSession(userId) : '';
    return app.fetch(new Request(origin + path + route, {
      method: body ? 'POST' : 'GET', headers: { origin, cookie, 'content-type':'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    }));
  };
  return { ...h, app, nodeId, call };
}

test('Сигналы исполнителя учитывают доступ, паузу, истечение, завершение и не создают событий проекта', async t => {
  const { db, access, anna, boris, stranger, projectId, nodeId, borisId, graph, call, ok, create } = await world(t);
  const signal = { kind:'worker', state:'idle' } as const;
  const status = () => nodeStatus(db, anna, projectId, nodeId);
  assert.deepEqual(await status(), { active:true, connection:null });
  assert.equal((await call(null, '/heartbeat', signal)).status, 401);
  assert.equal((await call(stranger.userId, '/status')).status, 404);
  assert.equal((await call(stranger.userId, '/heartbeat', signal)).status, 404);
  assert.equal((await call(boris.userId, '/heartbeat', { ...signal, password:'не нужно' })).status, 422);
  const note = await create(anna, 'note', 'Текст');
  await assert.rejects(heartbeat(db, anna, projectId, note.objectId, signal), code('NOT_FOUND'));
  const before = await graph.manifest(anna, projectId);
  assert.deepEqual(await (await call(boris.userId, '/heartbeat', signal)).json(), { active:true });
  const state = await status();
  assert.ok(state.connection?.online);
  assert.equal(state.connection.memberId, borisId);
  assert.deepEqual((await nodeList(db, anna, projectId, {})).items[0].connection, state.connection);
  assert.deepEqual(await (await call(anna.userId, '/status')).json(), state);
  assert.deepEqual((await graph.sync(anna, projectId, before.cursor)).changes, []);
  assert.equal((await graph.get(anna, projectId, nodeId)).version, 1);
  await db.query("update node_connections set seen_at=now()-interval '91 seconds'");
  assert.equal((await status()).connection?.online, false);
  await ok(anna, { op:'patch', objectId:nodeId, baseVersion:1, patch:{ fields:{ state:'paused' } } });
  assert.deepEqual(await heartbeat(db, boris, projectId, nodeId, { kind:'worker', state:'busy' }), { active:false });
  assert.equal((await status()).connection?.state, 'busy');
  assert.equal((await status()).active, false);
  await heartbeat(db, boris, projectId, nodeId, { kind:'worker', state:'stopped' });
  assert.equal((await status()).connection?.online, false);
  await heartbeat(db, boris, projectId, nodeId, { kind:'nano', state:'idle' });
  assert.equal((await status()).connection?.kind, 'nano');
  await access.removeMember(anna, projectId, borisId);
  assert.equal((await status()).connection, null);
  await assert.rejects(heartbeat(db, boris, projectId, nodeId, signal), code('NOT_FOUND'));
  await ok(anna, { op:'delete', baseVersion:2, objectId:nodeId });
  await assert.rejects(status(), code('NOT_FOUND'));
});

test('Бюджет JSON отдаёт исходный текст за 240 символами, сокращает с отметкой, сохраняет порядок и версии', async t => {
  const { db, anna, projectId, nodeId, call, create, ok } = await world(t);
  const special = 'Кавычки " и перенос\n🪻'.repeat(2500);
  const source = await create(anna, 'note', 'У задачи', { body:'Я'.repeat(550) + 'Деталь' });
  const profile = await create(anna, 'note', 'У ноды', { body:special });
  await ok(anna, { op:'link', objectId:nodeId, baseVersion:1, relation:'context', toId:source.objectId });
  await ok(anna, { op:'link', objectId:nodeId, baseVersion:2, relation:'context', toId:profile.objectId });
  const task = await create(anna, 'task', 'Запрос', {}, { links:[{ relation:'about', toId:source.objectId }] });
  await ok(anna, { op:'dispatch', objectId:task.objectId, baseVersion:1, nodeId });
  for (let i=0; i<10; i++) await create(anna, 'shared_context', 'Общие ' + i, { body:special.slice(0, 3000) });
  const params = { taskId:task.objectId };
  const brief = await nodeContext(db, anna, projectId, nodeId, params);
  assert.equal(String(brief.items.find(m => m.id === source.objectId)?.fields.body).length, 241);
  const url = '/context?taskId=' + task.objectId;
  for (const budget of [8000, 12000, 64000]) {
    const raw = await (await call(anna.userId, url + '&budget=' + budget)).text();
    assert.ok(raw.length <= budget);
    const packet = endpoints['GET /projects/{projectId}/nodes/{id}/context'].response.parse(JSON.parse(raw));
    assert.deepEqual(packet.items.slice(0,3).map(i => i.scope), ['task','node','shared']);
    assert.equal(packet.items[0].version, 1);
    assert.ok(String(packet.items[0].fields.body).endsWith('Деталь'));
    assert.equal(packet.items.length + packet.coverage!.omitted, 12);
    assert.equal(packet.nextCursor, null);
    assert.ok(packet.coverage!.shortened.includes(profile.objectId));
    assert.ok(String(packet.items[1].fields.body).isWellFormed());
    if (budget === 8000) assert.ok(packet.coverage!.omitted > 0);
  }
  assert.equal((await call(anna.userId, url + '&budget=400')).status, 422);
  assert.equal((await call(anna.userId, url + '&budget=8000&cursor=' + nodeId)).status, 422);
});

test('Исполнитель проверяет модель без данных проекта, обновляет сессию и повторяет запись после потери ответа', async t => {
  const { app, access, projectId, nodeId, anna, token, ok, create, graph, db } = await world(t);
  const secret = randomUUID();
  const account = { login:'worker.runner', password:randomUUID(), name:'Исполнитель' };
  const user = await access.createUser(account);
  await access.acceptInvite({ userId:user.id, channel:'web' }, await token());
  const env = { WORKER_PROJECT:projectId, WORKER_NODE:nodeId, WORKER_LOGIN:account.login, WORKER_PASSWORD:account.password,
    WORKER_MODEL_URL:'http://127.0.0.1:8080/v1/chat/completions', WORKER_MODEL:'test', WORKER_CONTEXT_CHARS:'8000' };
  const job = await create(anna, 'task', secret);
  await ok(anna, { op:'dispatch', objectId:job.objectId, baseVersion:1, nodeId });
  const task = () => graph.get(anna, projectId, job.objectId);
  const prompts: string[] = [], pulses: string[] = [], attempts: string[] = [];
  let expired = false, logins = 0, lose = true, reserved = false;
  const stop = new AbortController();
  t.mock.method(globalThis, 'fetch', async (url: string | URL, options: RequestInit) => {
    const req = new Request(url,options);
    if (req.url === env.WORKER_MODEL_URL) {
      assert.equal(req.headers.get('cookie'), null);
      prompts.push(await req.text());
      return Response.json({ choices:[{ message:{ content:'Ответ' } }] });
    }
    if (req.url.endsWith('/auth/login')) logins++;
    if (reserved && req.url.endsWith('/manifest')) {
      const m = await (await app.fetch(req)).json();
      return Response.json({ ...m, infobotNodeId:nodeId });
    }
    if (req.url.includes('/queue?') && !expired) { expired = true; return new Response(null, {status:401}); }
    if (req.url.endsWith('/heartbeat')) pulses.push((await req.clone().json()).state);
    if (req.url.endsWith('/mutations')) {
      const op = (await req.clone().json()).operations[0];
      if (op.status === 'done') {
        attempts.push(op.requestId);
        const response = await app.fetch(req);
        if (lose) { lose = false; throw new Error('Потерян ответ'); }
        stop.abort();
        return response;
      }
    }
    return app.fetch(req);
  });
  await assert.rejects(worker({ ...env, WORKER_MODEL_URL:'https://remote.test/v1' }), /localhost/);
  await assert.rejects(worker({ ...env, PUBLIC_URL:'http://unsafe.test' }), /HTTPS/);
  await assert.rejects(worker({ ...env, WORKER_CONTEXT_CHARS:'7000' }), /WORKER_CONTEXT_CHARS/);
  assert.match(String(await worker(env, false, undefined, true)), /проверены/);
  assert.equal(logins, 2);
  assert.equal(prompts.length, 1);
  assert.ok([projectId, nodeId, secret, account.password].every(s => !prompts[0].includes(s)));
  assert.equal((await task()).fields.status, 'todo');
  assert.equal((await nodeStatus(db, anna, projectId, nodeId)).connection, null);
  await worker(env, true, stop.signal);
  assert.deepEqual(pulses, ['idle', 'busy', 'idle', 'stopped']);
  assert.equal(prompts.length, 2);
  assert.ok(prompts[1].includes(secret) && !prompts[1].includes(account.password));
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0], attempts[1]);
  assert.equal((await task()).fields.result, 'Ответ');
  assert.equal((await task()).version, 4);
  assert.equal((await nodeStatus(db, anna, projectId, nodeId)).connection?.online, false);
  const huge = await create(anna, 'task', 'Длинное описание', { description:'А'.repeat(12_000) + ' git push' });
  await ok(anna, { op:'dispatch', objectId:huge.objectId, baseVersion:1, nodeId });
  reserved = true;
  await assert.rejects(worker(env), /Инфобота/);
  assert.equal((await graph.get(anna,projectId,huge.objectId)).fields.status,'todo');
  reserved = false;
  assert.equal(await worker(env), 'blocked');
  assert.equal(prompts.length, 2, 'модель не должна видеть обрезанное задание');
});

test('Краткий режим передаёт задание, память и источники без метаданных профиля',async t=>{
  const h=await world(t);
  const note=await h.create(h.anna,'note','Оформление',{body:'Горизонтальная обложка.'});
  const task=await h.create(h.anna,'task','Какой формат нужен?',{}, {links:[{relation:'about',toId:note.objectId}]});
  await h.ok(h.anna,{op:'dispatch',objectId:task.objectId,baseVersion:1,nodeId:h.nodeId});
  await h.ok(h.anna,{op:'patch',objectId:h.nodeId,baseVersion:1,patch:{fields:{memory:'Учитывай размер.'}}});
  const raw=await nodeContext(h.db,h.anna,h.projectId,h.nodeId,{taskId:task.objectId,budget:8000});
  const packet=endpoints['GET /projects/{projectId}/nodes/{id}/context'].response.parse(raw);
  const text=briefContext(packet);
  assert.ok(Buffer.byteLength(text)<=1450);
  assert.ok(!text.includes(h.projectId));
  assert.deepEqual(JSON.parse(text),{task:'Какой формат нужен?',node:'Учитывай размер.',items:['Оформление v1 — Горизонтальная обложка.'],omitted:0});
  packet.items[0].fields.body='Д'.repeat(800);
  assert.throws(()=>briefContext(packet),/слишком длинный/);
  packet.task!.fields.description='Я'.repeat(1000);
  assert.throws(()=>briefContext(packet),/сократите задание/);
});

test('Специальный транспорт Nano для Railway нельзя применить к другому серверу', async () => {
  await assert.rejects(worker({
    PUBLIC_URL: 'https://example.org', WORKER_RAILWAY_TLS: '1', WORKER_MODEL: 'test',
    WORKER_PROJECT: randomUUID(), WORKER_NODE: randomUUID(), WORKER_LOGIN: 'nano',
    WORKER_PASSWORD: 'example', WORKER_MODEL_URL: 'http://localhost:18311/v1/chat/completions',
  }), /только на основном сайте/);
});
