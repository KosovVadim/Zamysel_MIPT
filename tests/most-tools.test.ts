import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setup} from './helpers.ts';
import {createApp} from '../src/app.ts';
import {describeMostTool,toolNames} from '../src/most-tools.ts';

test('MOST: default, expanded, member and child grants',async()=>{
  const w=await setup(), origin='http://localhost', path='/most/'+w.projectId;
  const dir=await mkdtemp(join(tmpdir(),'most-ax-'));
  const app=await createApp({db:w.db,publicUrl:origin,secret:'test',filesDir:dir,embedder:null});
  const send=(cookie:string,body?:object,url=path)=>app.fetch(new Request(origin+url,{
    method:body?'POST':'GET',headers:{cookie,origin,accept:'application/json','content-type':'application/json'},
    body:body?JSON.stringify(body):undefined
  }));
  const call=(cookie:string,tool:string,args:object={})=>send(cookie,{action:'call',tool,args});
  const ok=async (request:Promise<Response>)=>{
    const response=await request, data=await response.json();
    assert.equal(response.status,200,JSON.stringify(data.error));
    return data;
  };
  const pair=async(session:string,expanded=false)=>{
    const response=await send('',{action:'pair'},path+'/device');
    const {code}=await response.json();
    await ok(send(session,{action:'approve',code,expanded},path+'/device'));
    return response.headers.get('set-cookie')!.split(';')[0];
  };
  try {
    for(const name of toolNames) assert.equal(describeMostTool(name,true).input.type,'object');
    const owner='zamysel_session='+await w.access.openSession(w.anna.userId);
    const member='zamysel_session='+await w.access.openSession(w.boris.userId);
    const basic=await pair(owner), full=await pair(owner,true), guest=await pair(member,true);
    assert.equal((await ok(send(basic))).actions.call,undefined);
    assert.equal((await call(basic,'mutate')).status,403);
    assert.equal((await call(guest,'invite',{params:{requestId:'test'}})).status,403);
    assert.equal((await call(full,'__proto__')).status,403);
    assert.equal((await call(full,'query',{params:{mode:'list',projectId:w.projectId}})).status,422);
    assert.equal((await call(full,'fileRead',{id:'bad'})).status,422);
    assert.ok((await ok(send(full))).actions.call.tools.includes('invite'));
    assert.ok(!(await ok(send(guest))).actions.call.tools.includes('removeMember'));
    assert.ok((await ok(call(guest,'members'))).result.items.length>=2);
    const invite=await ok(call(full,'invite',{params:{requestId:'ax-invite'}}));
    await ok(call(full,'revokeInvite',{id:invite.result.inviteId}));
    const file=await ok(call(full,'uploadText',{name:'Отчёт.md',text:'Готово',requestId:'ax-file'}));
    await ok(call(full,'fileRead',{id:file.result.fileId}));
    const mutate=async (op:object)=>{
      const response=await ok(call(full,'mutate',{params:{operations:[{requestId:crypto.randomUUID(),...op}]}}));
      const [result]=response.result.results;
      assert.ok(result.ok,JSON.stringify(result));
      return result;
    };
    const task=await mutate({op:'create',object:{type:'task',title:'Защита',fields:{}}});
    const note=await mutate({op:'create',object:{type:'note',title:'Протокол',fields:{body:'Решение'}}});
    await mutate({op:'link',objectId:note.objectId,baseVersion:1,relation:'mentions',toId:task.objectId});
    const graph=await ok(call(guest,'graph'));
    assert.equal(graph.result.items.find((x:any)=>x.id===note.objectId).links[0].toId,task.objectId);
    await mutate({op:'unlink',objectId:note.objectId,baseVersion:2,relation:'mentions',toId:task.objectId});
    await mutate({op:'delete',objectId:note.objectId,baseVersion:3});
    await ok(call(full,'nodes'));
    await ok(call(full,'queue'));
    const retry = ()=>call(full,'createProject',{params:{name:'Отдельный проект',requestId:'separate'}});
    const separate = await retry();
    const separatePath=new URL((await separate.json()).result.href).pathname;
    assert.equal((await retry()).status,200);
    await ok(send(owner,{action:'revoke'},separatePath+'/device'));
    assert.equal((await retry()).status,403);
    const child=await call(full,'createProject',{params:{name:'Следующий проект',requestId:'ax-project'}});
    const childPath=new URL((await ok(Promise.resolve(child))).result.href).pathname;
    const childCookie=child.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await send(childCookie,undefined,childPath)).status,200);
    assert.equal((await send(full,undefined,childPath)).status,401);
    await ok(send(owner,{action:'revoke'},path+'/device'));
    assert.equal((await send(childCookie,undefined,childPath)).status,401);
    assert.equal((await send(guest)).status,200);
  } finally {
    await app.files.stop();
    await w.close();
    await rm(dir,{recursive:true,force:true});
  }
});
