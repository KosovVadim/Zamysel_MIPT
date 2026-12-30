import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chat, chatScope, infobotConfig } from '../src/infobot.ts';
import { sha } from '../src/access.ts';
import { Graph } from '../src/graph.ts';
import { setup } from './helpers.ts';

test('Чат Nano: доступ, повтор отправки, выдача полной карточки и отзыв ссылки',async()=>{
  const t=await setup();
  try{
    const token=randomUUID();
    const node=await t.create(t.anna,'node','Nano',{memory:'Чат · '+sha(token)});
    const ask=(key:string,body={},user=t.stranger)=>chat(t.db,t.graph,key,async()=>user.userId,body,'test',t.projectId,node.objectId);
    await assert.rejects(ask('invalid'));
    await assert.rejects(ask(''));
    await assert.rejects(ask(token,{question:'  ',requestId:randomUUID()}));
    const rules=await t.create(t.anna,'note','Правила',{body:'Проверяет Анна'});
    await t.ok(t.anna,{op:'link',objectId:node.objectId,baseVersion:1,relation:'context',toId:rules.objectId});
    const overview=await ask(token,{overview:true});
    assert.ok(overview.docs?.some(d=>d.body==='Проверяет Анна'));
    assert.deepEqual(overview.materials,[{relation:'context',toId:rules.objectId,type:'note',title:'Правила'}]);
    assert.equal('memory' in overview,false);
    const rollback={material:{title:'Не сохранять',body:'Отмена при недоступности ноды'},requestId:randomUUID()};
    const paused=await t.create(t.anna,'node','Остановлена',{state:'paused',memory:'Чат · '+sha(token)});
    await assert.rejects(chat(t.db,t.graph,token,async()=>t.stranger.userId,rollback,'test',t.projectId,paused.objectId));
    assert.ok(!(await ask(token,{overview:true})).docs?.some(d=>d.title===rollback.material.title));
    const add={material:{title:'  Регламент  ',body:'Согласовать с автором.'},requestId:randomUUID()};
    await assert.rejects(ask('invalid',add));
    await assert.rejects(ask(token,{...add,question:'чужая операция'}));
    await assert.rejects(ask(token,{...add,material:{title:'Тест',body:'   '}}));
    await assert.rejects(ask(token,{...add,material:{title:'X',body:'Ф'.repeat(4001)}}));
    await assert.rejects(ask(token,{question:'Что?',requestId:randomUUID(),materialId:node.objectId}));
    const saved=await ask(token,add);
    const job=saved.indexes![0];
    assert.equal(job.title,'Регламент');
    assert.equal(job.id,saved.submitted);
    assert.equal(job.status,'todo');
    assert.equal(saved.tasks.length,0);
    assert.equal((await ask(token,add)).indexes?.length,1);
    assert.equal((await ask(token,{overview:true})).docs?.filter(d=>d.title==='Регламент').length,1);
    await assert.rejects(ask(token,{...add,material:{title:'Другой',body:'Правка'}}));
    const at={objectId:job.id,nodeId:node.objectId,op:'work'};
    const doing=await t.ok(t.anna,{...at,baseVersion:2,status:'doing'});
    assert.equal((await ask(token)).indexes?.[0].status,'doing');
    const partial=JSON.stringify({completed:1,total:2});
    const step=await t.ok(t.anna,{op:'patch',objectId:job.id,baseVersion:doing.version,patch:{fields:{result:partial}}});
    assert.equal((await ask(token)).indexes?.[0].result,partial);
    const report=JSON.stringify({source:job.materialId,version:1,total:1,completed:1});
    await t.ok(t.anna,{...at,baseVersion:step.version,status:'done',result:report});
    assert.equal((await ask(token)).indexes?.[0].result,report);
    const input={materialId:job.materialId,question:'Кто проверяет монтаж?',requestId:randomUUID()};
    const {tasks:[task]}=await ask(token,input);
    assert.equal(task.status,'todo');
    assert.deepEqual(task.links.map((link:{relation:string,toId:string})=>[link.relation,link.toId]),[
      ['routed_to',node.objectId],['about',job.materialId]
    ]);
    assert.ok((await t.graph.get(t.anna,t.projectId,task.id)).links.some(l=>l.relation==='about'&&l.toId===job.materialId));
    assert.equal((await ask(token,input)).tasks.length,1);
    const target={objectId:task.id,nodeId:node.objectId,op:'work'};
    const started=await t.ok(t.anna,{...target,baseVersion:2,status:'doing'});
    const result=JSON.stringify({answer:'Ответ'.repeat(100),sources:[{id:rules.objectId},{id:rules.objectId},{id:randomUUID()}]});
    await t.ok(t.anna,{...target,baseVersion:started.version,status:'done',result});
    assert.equal((await ask('',{},t.boris)).tasks[0].result,result);
    const map=await t.graph.map(t.boris,t.projectId);
    const card=map.items.find(item=>item.id===task.id)!;
    assert.deepEqual(card.sources,[rules.objectId]);
    assert.ok(card.links.some(link=>link.relation==='about'&&link.toId===job.materialId));
    assert.doesNotMatch(JSON.stringify(map),/ОтветОтвет|Проверяет Анна|Чат · /);
    await assert.rejects(t.graph.map(t.stranger,t.projectId));
    const followup = {requestId:randomUUID(),previousId:task.id,question:'Когда?',materialId:job.materialId};
    await assert.rejects(ask(token,{...followup,materialId:undefined}));
    await assert.rejects(ask(token,{...followup,materialId:rules.objectId}));
    await assert.rejects(ask(token,{...followup,previousId:job.id}));
    await assert.rejects(ask(token,{...followup,previousId:randomUUID()}));
    const reply = await ask(token,followup);
    assert.equal(reply.submitted,(await ask(token,followup)).submitted);
    assert.deepEqual(await chatScope(t.db,reply.submitted!),{materialId:job.materialId,previousId:task.id});
    assert.ok(reply.tasks[0].links.some((l:{relation:string})=>l.relation==='mentions'));
    assert.equal(reply.notes?.length,2);
    assert.equal(reply.worker,null);
    assert.equal(reply.active,true);
    const refresh = {requestId:randomUUID(),reindexId:job.materialId};
    await assert.rejects(ask(token,{...refresh,reindexId:node.objectId}));
    const updated = await ask(token,refresh);
    assert.equal(updated.indexes?.length,2);
    assert.equal(updated.indexes?.[0].materialId,job.materialId);
    assert.equal(updated.indexes?.[0].status,'todo');
    assert.equal(updated.notes?.length,2);
    assert.equal((await ask(token,refresh)).submitted,updated.submitted);
    await t.ok(t.anna,{op:'unlink',objectId:task.id,baseVersion:4,relation:'about',toId:job.materialId});
    await assert.rejects(ask(token,{...followup,requestId:randomUUID(),materialId:undefined}));
    assert.equal((await chatScope(t.db,task.id)).materialId,job.materialId);
    await t.ok(t.anna,{op:'patch',objectId:node.objectId,baseVersion:2,patch:{fields:{memory:'Ссылка отозвана'}}});
    await assert.rejects(ask(token));
  }finally{await t.close()}
});

test('Настройка чата не допускает частичную пару ID или невалидный хеш',()=>{
  const projectId = randomUUID(), nodeId = randomUUID();
  assert.throws(()=>infobotConfig({INFOBOT_NODE_ID:nodeId}),/вместе/);
  assert.throws(()=>infobotConfig({INFOBOT_GUEST_HASH:'token'}),/SHA-256/);
  assert.deepEqual(infobotConfig({INFOBOT_NODE_ID:nodeId,INFOBOT_PROJECT_ID:projectId.toUpperCase()}),{projectId,nodeId});
});

test('Отдельная очередь Инфобота и исходный материал вопроса сохраняются для всех клиентов', async t => {
  const h = await setup();
  t.after(h.close);
  const { db, anna, boris, projectId } = h;
  const nodeId = (await h.create(anna, 'node', 'Nano')).objectId;
  const graph = new Graph(db, { projectId, nodeId });
  const mcp = { ...boris, channel: 'mcp' as const };
  assert.equal((await graph.manifest(mcp, projectId)).infobotNodeId, nodeId);
  const other = await h.access.createProject(anna, { name: 'Другой проект', requestId: 'other' });
  assert.equal('infobotNodeId' in await graph.manifest(anna, other.id), false);
  const task = await h.create(anna, 'task', 'Проверить монтаж');
  const route = async (target: string, objectId = task.objectId, baseVersion = 1) =>
    (await graph.mutate(mcp, projectId, [{ op:'dispatch', objectId, baseVersion, nodeId:target, requestId:randomUUID() }], 'test')).results[0];
  for (const target of ['auto', nodeId]) {
    const result = await route(target);
    assert.ok(!result.ok && result.error.code === 'NO_NODE');
  }
  const worker = await h.create(anna, 'node', 'Редактор');
  assert.ok((await route('auto')).ok);
  const ordinary = await graph.get(anna, projectId, task.objectId);
  assert.equal(ordinary.links[0].toId, worker.objectId);
  assert.equal('chatScope' in ordinary, false);
  const ask = (body: object) => chat(db, graph, '', async () => boris.userId, { requestId:randomUUID(), ...body }, 'test', projectId, nodeId);
  const add = await ask({material:{title:'Срок', body:'Два дня.'}});
  const materialId = add.indexes![0].materialId;
  const questionId = (await ask({question:'Какой срок?', materialId})).submitted!;
  for (const job of [add.submitted!, questionId]) {
    assert.equal((await graph.get(mcp, projectId, job)).links.find(link => link.relation === 'routed_to')?.toId, nodeId);
    assert.equal((await route(worker.objectId, job, 2)).ok, false);
  }
  const edit = (await graph.mutate(mcp, projectId, [{op:'patch',objectId:questionId,baseVersion:2,
    patch:{fields:{description:'Обычное поручение'}},requestId:randomUUID()}], 'test')).results[0];
  assert.ok(!edit.ok && edit.error.code === 'VALIDATION');
  await h.ok(anna, { op:'unlink', objectId:questionId, baseVersion:2, relation:'about', toId:materialId });
  const scoped = await graph.get(mcp, projectId, questionId);
  assert.equal(scoped.chatScope?.materialId, materialId);
  assert.equal(scoped.links.some(link => link.relation === 'about'), false);
  await assert.rejects(graph.get(h.stranger, projectId, questionId));
});
