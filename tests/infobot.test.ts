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
    await t.create(t.anna,'note','Правила',{body:'Проверяет Анна'});
    const overview=await ask(token,{overview:true});
    assert.ok(overview.docs?.some(d=>d.body==='Проверяет Анна'));
    const input={question:'Кто проверяет монтаж?',requestId:randomUUID()};
    const {tasks:[task]}=await ask(token,input);
    assert.equal(task.status,'todo');
    assert.equal((await ask(token,input)).tasks.length,1);
    const target={objectId:task.id,nodeId:node.objectId,op:'work'};
    const started=await t.ok(t.anna,{...target,baseVersion:2,status:'doing'});
    const result=JSON.stringify({answer:'Ответ'.repeat(100),sources:[]});
    await t.ok(t.anna,{...target,baseVersion:started.version,status:'done',result});
    assert.equal((await ask('',{},t.boris)).tasks[0].result,result);
    await t.ok(t.anna,{op:'patch',objectId:node.objectId,baseVersion:1,patch:{fields:{memory:'Ссылка отозвана'}}});
    await assert.rejects(ask(token));
  }finally{await t.close()}
});
