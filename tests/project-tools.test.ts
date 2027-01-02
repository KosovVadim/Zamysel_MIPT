import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setup} from './helpers.ts';
import {createApp} from '../src/app.ts';
import {projectTools} from '../src/project-tools.ts';
import {tmpdir} from 'node:os';

test('shared tools: project pinning, role, transport and MCP/JSON/HTML parity',async t=>{
  const w=await setup(), origin='http://localhost', path='/most/'+w.projectId;
  const app=await createApp({db:w.db,publicUrl:origin,secret:'test',filesDir:tmpdir(),embedder:null});
  t.after(async()=>{await app.files.stop();await w.close();});
  const cookie='zamysel_session='+await w.access.openSession(w.boris.userId);
  const send=(body:object)=>app.fetch(new Request(origin+path,{method:'POST',
    headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify(body)}));
  const ok=async(p:Promise<Response>)=>{
    const response=await p, data=await response.json();
    assert.equal(response.status,200,JSON.stringify(data.error));
    return data.result;
  };
  const mcp=projectTools(app,w.boris,{channel:'mcp'});
  const {tools}=await ok(send({action:'tools'}));
  assert.deepEqual(tools.map((tool:{name:string})=>tool.name),[...mcp.keys()]);
  for(const {name} of tools) {
    const schema=await ok(send({action:'inspect',tool:name}));
    assert.equal(schema.inputSchema.type,'object');
    assert.ok(!('projectId' in schema.inputSchema.properties));
    if(name==='members') assert.deepEqual(schema.inputSchema.properties.op.enum,['list']);
  }
  const invoke=(tool:string,args:object)=>send({action:'invoke',tool,args});
  const node=await w.create(w.anna,'node','Редактор');
  const context={mode:'context',id:node.objectId,budget:8000};
  const packet=await ok(invoke('query',context));
  assert.equal(packet.coverage.budget,8000);
  const rpcContext=await mcp.get('query')!.execute({...context,projectId:w.projectId},'trace');
  assert.deepEqual(packet,JSON.parse(JSON.stringify(rpcContext.data)));
  assert.equal((await invoke('query',{...context,budget:64001})).status,422);
  assert.equal((await invoke('query',{...context,mode:'list'})).status,422);
  assert.equal((await invoke('members',{op:'invite',requestId:'test'})).status,422);
  assert.equal((await invoke('query',{mode:'list',projectId:w.projectId})).status,422);
  assert.equal((await invoke('projects',{op:'list'})).status,422);
  assert.equal((await invoke('__proto__',{})).status,403);
  const title='Проверить & + #';
  const created=await ok(invoke('mutate',{operations:[{op:'create',requestId:'shared-create',object:{type:'note',title}}]}));
  const id=created.results[0].objectId;
  const args={id,mode:'get'};
  const rpc=await mcp.get('query')!.execute({...args,projectId:w.projectId},'trace');
  assert.deepEqual(await ok(invoke('query',args)),JSON.parse(JSON.stringify(rpc.data)));

  const graphBatch=await ok(invoke('mutate',{operations:[
    {op:'create',requestId:'brief',object:{type:'note',title:'Бриф',fields:{body:'Защита в пятницу'}}},
    {op:'create',requestId:'pitch',object:{type:'task',title:'Доклад',links:[{relation:'about',toId:'$1'}]}}
  ]}));
  const [brief,pitch]=graphBatch.results;
  const route={mode:'get',id:pitch.objectId,via:[brief.objectId],previewNotes:true};
  const card=await ok(invoke('query',route));
  assert.equal(card.notes[0].excerpt,'Защита в пятницу');
  assert.equal(card.breadcrumbs[1].title,'Доклад');
  assert.deepEqual(JSON.parse(JSON.stringify((await mcp.get('query')!.execute({...route,projectId:w.projectId},'trace')).data)),card);
  const device=path+'/device';
  const control=async(action:string,code?:string)=>app.fetch(new Request(origin+device,{method:'POST',
    headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify({action,code})}));
  const {nonce}=await (await control('issue')).json();
  const read=(query:string)=>app.fetch(new Request(origin+path+'?project='+nonce+'&'+query));
  const html=await (await app.fetch(new Request(origin+path+'?connect='+nonce))).text();
  assert.equal((await control('approve',/Код подключения: (\d{8})/.exec(html)![1])).status,200);
  const list=await (await read('action=tools')).text();
  assert.match(list,/action=inspect&amp;tool=query/);
  assert.doesNotMatch(list,/action=inspect&amp;tool=mutate/);
  const call=(tool:string,params:object)=>read('action=invoke&tool='+tool+'&args='+encodeURIComponent(JSON.stringify(params)));
  assert.match(await (await call('query',args)).text(),/Проверить &amp; \+ #/);
  assert.equal((await call('mutate',{})).status,403);
  assert.equal((await call('projects',{op:'seen',seq:1})).status,422);
  assert.equal((await call('members',{op:'invite'})).status,422);
  assert.equal((await read('action=invoke&tool=query&args=bad')).status,422);
  await control('revoke');
  assert.equal((await read('action=tools')).status,401);
});
