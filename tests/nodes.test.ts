import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { code, setup } from './helpers.ts';
import { nodeList, queue, nodeContext } from '../src/nodes.ts';
import { preset } from '../src/preset.ts';

test('ноды, контекст, маршрутизация и параллельное получение задачи', async () => {
  const t = await setup();
  const { db, projectId: p, anna, boris, stranger, graph, create, ok, fail } = t;
  try {
    const shared = await create(boris, 'shared_context', 'Общие правила', { body: 'Используем русский язык' });
    const note = await create(anna, 'note', 'План', { body: 'Новая версия' });
    const file = await create(anna, 'note', 'Только для задачи');
    const material = { relation: 'context', toId: note.objectId };
    const profile = { keywords: ['C++', 'разбор'], memory: 'Важное'.repeat(100) };
    const n = await create(anna, 'node', 'Нода 1', profile, { links: [material] });
    const other = await create(anna, 'node', 'Нода 2', { keywords: ['C++'] });
    const job = await create(boris, 'task', 'Разбор ошибки C++', { assigneeId: t.borisId }, { links: [{ relation: 'about', toId: file.objectId }] });
    const obj = { objectId: job.objectId, baseVersion: 1 };
    const route = { ...obj, op: 'dispatch', nodeId: 'auto', requestId: 'assign' };
    assert.equal((await fail(boris, { op: 'create', object: { type: 'node', title: 'Чужая' } })).status, 403);
    assert.equal((await fail(anna, { op: 'link', ...obj, relation: 'routed_to', toId: other.objectId })).status, 422);
    assert.deepEqual(await ok(boris, route), await ok(boris, route));
    const q = await queue(db, boris, p, { nodeId: n.objectId });
    assert.equal(q.items[0].fields.assigneeId, t.borisId);
    assert.equal(q.items[0].version, 2);
    assert.equal((await queue(db, boris, p, { nodeId: 'none' })).items.length, 0);
    const get = (cursor?: string) => nodeContext(db, boris, p, n.objectId, {taskId: job.objectId, limit: 2, cursor});
    const packet = await get();
    assert.equal(packet.node.fields.memory, profile.memory);
    assert.equal(packet.task?.id, job.objectId);
    const items = [...packet.items, ...(await get(packet.nextCursor!)).items];
    assert.deepEqual(Object.fromEntries(items.map(i => [i.scope, i.id])), { shared: shared.objectId, node: note.objectId, task: file.objectId });
    assert.deepEqual((await nodeContext(db, anna, p, other.objectId, {})).items.map(i => i.id), [shared.objectId]);
    await assert.rejects(nodeContext(db, stranger, p, n.objectId, {}), code('NOT_FOUND'));
    await assert.rejects(nodeContext(db, anna, p, other.objectId, {taskId: job.objectId}), code('NOT_FOUND'));
    await ok(boris, {op: 'patch', objectId: shared.objectId, baseVersion: 1, patch: {fields: {body: 'Изменено'}}});
    assert.equal((await nodeContext(db, anna, p, other.objectId, {})).items[0].fields.body, 'Изменено');
    const work = { ...obj, baseVersion: 2, op: 'work', status: 'doing', nodeId: n.objectId };
    const attempts = await Promise.all([anna, boris].map(ctx => t.mutate(ctx, work)));
    assert.equal(attempts.filter(([r]) => r.ok).length, 1);
    assert.equal((await nodeList(db, anna, p, {})).items.find(i => i.id === n.objectId)?.running, 1);
    assert.equal((await fail(anna, { op: 'delete', objectId: n.objectId, baseVersion: 1 })).error.code, 'NODE_BUSY');
    await ok(anna, { op: 'patch', objectId: n.objectId, baseVersion: 1, patch: {fields: {state: 'paused'}} });
    await ok(boris, { ...route, requestId: 'reassign', baseVersion: 3 });
    assert.equal((await queue(db, anna, p, {nodeId: other.objectId})).items[0].fields.status, 'todo');
    assert.equal((await fail(boris, { ...work, baseVersion: 4 })).error.code, 'NOT_ASSIGNED');
    await ok(boris, { ...work, nodeId: other.objectId, baseVersion: 4 });
    await ok(boris, { ...work, status: 'done', nodeId: other.objectId, baseVersion: 5, result: 'Проверено' });
    assert.equal((await graph.get(anna,p,job.objectId)).fields.result, 'Проверено');
    assert.equal((await queue(db, boris, p, { status: 'open' })).items.length, 0);
  } finally { await t.close(); }
});

test('миграция сохраняет расширения существующего проекта и добавляет те же типы, что в новом', async () => {
  const t = await setup();
  try {
    const {db,projectId:p} = t;
    await db.query("delete from schemas where project_id=$1 and type in ('node','node_template','shared_context')", [p]);
    await db.query("delete from views where project_id=$1 and id='nodes'", [p]);
    await db.query(`update schemas set definition = jsonb_set((definition::jsonb #- '{fields,result}') #- '{relations,routed_to}',
      '{fields,own}', '{"type":"text","label":"Особое поле"}')::json where project_id=$1 and type='task'`, [p]);
    await db.exec(await readFile('migrations/002_nodes.sql', 'utf8'));
    for (const type of ['node', 'node_template', 'shared_context']) {
      const [{definition}] = await db.query('select definition from schemas where project_id=$1 and type=$2',[p,type]);
      assert.deepEqual(definition,preset(null).types[type]);
    }
    const task = await t.graph.schema(t.anna,p,'task');
    assert.ok(task.relations.routed_to && task.fields.result && task.fields.own);
    assert.ok((await t.graph.manifest(t.anna,p)).views.find(v=>v.id==='nodes'));
  } finally { await t.close(); }
});
