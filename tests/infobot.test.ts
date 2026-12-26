import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chat } from '../src/infobot.ts';
import { sha } from '../src/access.ts';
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
    const result=JSON.stringify({answer:'Ответ'.repeat(100),sources:[]});
    await t.ok(t.anna,{...target,baseVersion:started.version,status:'done',result});
    assert.equal((await ask('',{},t.boris)).tasks[0].result,result);
    await t.ok(t.anna,{op:'patch',objectId:node.objectId,baseVersion:2,patch:{fields:{memory:'Ссылка отозвана'}}});
    await assert.rejects(ask(token));
  }finally{await t.close()}
});
