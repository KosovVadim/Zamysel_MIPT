import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { serve } from '@hono/node-server';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { worker, workerProfiles } from '../scripts/worker.ts';
import { createApp, type App } from '../src/app.ts';
import { runDto, runInput } from '../src/contract.ts';
import { heartbeat, nodeContext, queue } from '../src/nodes.ts';
import { projectTools } from '../src/project-tools.ts';
import { projectRuns } from '../src/runs.ts';
import { code, setup } from './helpers.ts';

const idea = { title:'Мастерская в кампусе', brief:'Прокат велосипедов для студентов. Пилот длится неделю.',
  tasks:[{title:'Первые пользователи',description:'Назови одну группу студентов и её проблему.',nodeId:'auto'},
    {title:'Экономика',description:'Предложи один способ оплаты и один риск.',nodeId:'auto'}],
  synthesis:{title:'План пилота',description:'Включи аудиторию и способ оплаты. Дай один план на неделю.',nodeId:'auto'} };

test('Параллельные исполнители через HTTP получают общий материал и возвращают оба результата в итог', {timeout:240_000}, async t => {
  const h = await setup();
  const {anna,projectId,create} = h;
  let app:App, active=0, peak=0;
  const prompts:any[] = [];
  const localModel = process.env.RUNS_LOCAL_MODEL;
  const localUrl = process.env.RUNS_LOCAL_URL ?? 'http://127.0.0.1:11434/v1/chat/completions';
  if (localModel) assert.ok(['127.0.0.1','localhost'].includes(new URL(localUrl).hostname));
  const server = serve({port:0,hostname:'127.0.0.1',fetch:async (req:Request) => {
    if (new URL(req.url).pathname!=='/model') return app.fetch(req);
    const raw = await req.json(), packet = JSON.parse(raw.messages[1].content);
    prompts.push(packet);
    peak=Math.max(peak,++active);
    try {
      if (localModel) return await fetch(localUrl,{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({...raw,max_tokens:600,temperature:0}),redirect:'error',signal:AbortSignal.timeout(120_000)});
      // Первый вызов держим открытым до второго. Последовательная реализация тест не пройдёт.
      for (let i=0; i<200 && prompts.length<2; ++i) await new Promise(done=>setTimeout(done,25));
      return Response.json({choices:[{message:{content:'Ответ на '+packet.task.title},finish_reason:'stop'}]});
    } finally { active--; }
  }});
  t.after(async()=>{
    if ('closeAllConnections' in server) server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await app?.files.stop(); await h.close();
  });
  if (!server.listening) await new Promise(done=>server.once('listening',done));
  const address=server.address();
  assert.ok(address && typeof address!=='string');
  const origin='http://127.0.0.1:'+address.port;
  app=await createApp({db:h.db,publicUrl:origin,secret:'test',filesDir:h.files.dir,embedder:null});
  const sourceId=(await create(anna,'startup','Велокампус',{stage:'Идея',description:'На старте есть пять велосипедов.'})).objectId;
  const reportId=(await create(anna,'task','Проверка прототипа',{status:'done',result:'Онлайн-оплата пока недоступна.'})).objectId;
  const profiles:Record<string,NodeJS.ProcessEnv>={};
  for (const login of ['analyst','product']) {
    const nodeId=(await create(anna,'node',login,{instructions:'Ответь по-русски, не более двух предложений.'})).objectId;
    const password=randomUUID();
    const {id:userId}=await h.access.createUser({name:login,login,password});
    await h.access.acceptInvite({userId,channel:'web'},await h.token());
    await heartbeat(h.db,{userId,channel:'web'},projectId,nodeId,{kind:'worker',state:'idle'});
    profiles[nodeId]={PUBLIC_URL:origin,WORKER_PROJECT:projectId,WORKER_NODE:nodeId,WORKER_LOGIN:login,
      WORKER_PASSWORD:password,WORKER_MODEL_URL:origin+'/model',WORKER_MODEL:localModel || 'test'};
  }
  const mcp=projectTools(app,anna,{channel:'mcp',scope:projectId});
  const run=runDto.parse((await mcp.get('projects')!.execute({projectId,op:'startRun',
    run:{...idea,sourceId,materialIds:[reportId],requestId:randomUUID()}},'trace')).data);
  const [a,b,last]=run.tasks;
  assert.notEqual(a.nodeId,b.nodeId);
  assert.equal(last.status,'waiting');
  const collect=async()=>runDto.parse((await mcp.get('query')!.execute({mode:'run',projectId,id:run.id},'trace')).data);
  const paths=await Promise.all(Object.values(profiles).map(async env=>{
    const path=join(h.files.dir,'.env.worker.'+env.WORKER_LOGIN);
    await writeFile(path,Object.entries(env).map(([k,v])=>k+'='+v).join('\n'),{mode:0o600});
    return path;
  }));
  await assert.rejects(workerProfiles([paths[0],paths[0]]),/своя нода/);
  const results=await Promise.all((await workerProfiles(paths)).map(env=>worker(env)));
  const partial=await collect();
  assert.deepEqual(results,['done','done'],JSON.stringify(partial.tasks));
  assert.equal(peak,2);
  assert.equal(prompts.length,2);
  assert.deepEqual(new Set(prompts.map(p=>p.task.id)),new Set([a.id,b.id]));
  for (const packet of prompts) {
    assert.ok(packet.task.fields.description.includes(idea.brief));
    assert.equal(packet.items.find((i:any)=>i.id===sourceId)?.fields.description,'На старте есть пять велосипедов.');
  }
  assert.equal(partial.tasks[2].status,'todo');
  assert.equal(await worker(profiles[partial.tasks[2].nodeId!]),'done');
  const done=await collect();
  assert.equal(done.status,'done');
  assert.equal(prompts[2].coverage.requiredResults,2);
  for (const packet of prompts)
    assert.equal(packet.items.find((i:any)=>i.id===reportId)?.fields.result,'Онлайн-оплата пока недоступна.');
  for (const task of done.tasks.slice(0,2)) {
    const source=prompts[2].items.find((i:any)=>i.id===task.id);
    assert.equal(source.fields.result,(await h.graph.get(anna,projectId,task.id)).fields.result);
    assert.equal(source.version,task.version);
  }
  assert.deepEqual(done.tasks.map(t=>t.attempts),[1,1,1]);
  if (localModel) console.log({peak,model:localModel,results:done.tasks.map(t=>t.result)});
});

test('Запуск атомарен, идемпотентен и ограничен проектом. Итог недоступен до завершения всех поручений',async t=>{
  const h=await setup();
  t.after(h.close);
  const {anna,boris,stranger,db,projectId:p,graph,create,ok,fail}=h;
  const runs=projectRuns(graph);
  const a=(await create(anna,'node','Аналитик')).objectId;
  const b=(await create(anna,'node','Инженер')).objectId;
  const disabled=(await create(anna,'node','Пауза',{state:'paused'})).objectId;
  const plan=runInput.parse({...idea,requestId:'team'});
  assert.equal(runInput.safeParse({...plan,tasks:[plan.tasks[0]]}).success,false);
  await assert.rejects(runs.start(stranger,p,plan),code('NOT_FOUND'));
  await assert.rejects(runs.start(anna,p,{...plan,sourceId:randomUUID()}),code('NOT_FOUND'));
  await assert.rejects(runs.start(anna,p,{...plan,materialIds:[randomUUID()]}),code('NOT_FOUND'));
  await assert.rejects(runs.start(anna,p,{...plan,synthesis:{title:'Отчёт',nodeId:disabled}}),code('NO_NODE'));
  assert.equal((await db.query("select id from objects where type in ('task','note')")).length,0);
  const [run,copy]=await Promise.all([runs.start(boris,p,plan),runs.start(boris,p,plan)]);
  assert.deepEqual(copy,run);
  await assert.rejects(runs.start(boris,p,{...plan,title:'Другое'}),code('IDEMPOTENCY_MISMATCH'));
  await assert.rejects(runs.get(stranger,p,run.id),code('NOT_FOUND'));
  await assert.rejects(runs.control(stranger,p,run.id,{requestId:'cancel',action:'cancel'}),code('NOT_FOUND'));
  assert.equal((await runs.list(anna,p,{sourceId:run.sourceId})).items.length,1);
  assert.equal((await queue(db,anna,p,{status:'todo'})).items.length,2);
  const [first,second,final]=run.tasks;
  const preview=await nodeContext(db,boris,p,final.nodeId!,{taskId:final.id,budget:8000});
  assert.ok('coverage' in preview && preview.coverage.requiredResults===2);
  assert.deepEqual(new Set([first.nodeId,second.nodeId]),new Set([a,b]));
  const work=(task:typeof first)=>({op:'work',objectId:task.id,nodeId:task.nodeId,baseVersion:task.version,status:'doing'});
  assert.equal((await fail(anna,work(final))).error.code,'TASK_STATE');
  assert.equal((await fail(anna,{op:'patch',objectId:final.id,baseVersion:final.version,patch:{fields:{status:'doing'}}})).error.code,'TASK_STATE');
  const attempts=await Promise.all([boris,anna].map(ctx=>h.mutate(ctx,work(first))));
  assert.equal(attempts.filter(([r])=>r.ok).length,1);
  const won=attempts[0][0].ok ? boris : anna;
  const finish={...work(first),baseVersion:first.version+1,status:'done',result:'А'.repeat(10000)};
  assert.equal((await fail(won===anna ? boris : anna,finish)).error.code,'TASK_STATE');
  await ok(won,finish);
  assert.equal((await fail(anna,work(final))).error.code,'TASK_STATE');
  const {version}=await ok(anna,work(second));
  await ok(anna,{...work(second),baseVersion:version,status:'done',result:'Итог экономики'});
  const packet=await nodeContext(db,boris,p,final.nodeId!,{taskId:final.id,budget:8000});
  assert.ok('coverage' in packet);
  assert.ok(packet.coverage?.shortened.includes(first.id));
  assert.equal(packet.coverage?.requiredResults,2);
  await ok(anna,work(final));
  assert.equal((await fail(anna,{op:'patch',objectId:first.id,baseVersion:finish.baseVersion+1,patch:{fields:{result:'Противоречие'}}})).error.code,'TASK_STATE');
  const cancelled=await runs.control(anna,p,run.id,{requestId:'cancel',action:'cancel'});
  assert.deepEqual(cancelled.tasks.map(t=>t.status),['done','done','cancelled']);
  assert.equal((await fail(anna,{...work(final),baseVersion:final.version+1,status:'done',result:'Опоздал'})).error.code,'VERSION_CONFLICT');
  assert.equal((await queue(db,anna,p,{status:'todo'})).items.length,0);
  assert.equal((await runs.start(boris,p,plan)).status,'cancelled');
  await runs.start(anna,p,{...plan,sourceId:run.sourceId});
  const page=await runs.list(boris,p,{limit:1});
  assert.equal((await runs.list(boris,p,{limit:1,cursor:page.nextCursor!})).items[0].id,run.id);
});

test('Подключение ноды делит очередь без смены исполнителя начатой работы и лишних перезаписей',async t=>{
  const h=await setup();
  t.after(h.close);
  const {anna,db,projectId:p,graph,create,ok}=h;
  const runs=projectRuns(graph);
  const connect=async(title:string)=>{
    const node=(await create(anna,'node',title)).objectId;
    await heartbeat(db,anna,p,node,{kind:'worker',state:'idle'});
    return node;
  };
  const a=await connect('Первая');
  const run=await runs.start(anna,p,{...idea,requestId:'balance',synthesis:undefined,
    tasks:[...idea.tasks,{title:'План запуска',nodeId:'auto'}]});
  assert.ok(run.tasks.every(t=>t.nodeId===a));
  const [first]=run.tasks;
  await ok(anna,{op:'work',nodeId:a,objectId:first.id,baseVersion:first.version,status:'doing',lease:true});
  const b=await connect('Вторая');
  await runs.reconcile(anna,p,b);
  const balanced=await runs.get(anna,p,run.id);
  assert.equal(balanced.tasks[0].status,'doing');
  assert.deepEqual(balanced.tasks.map(t=>t.nodeId),[a,b,a]);
  const records=()=>db.query('select count(*) from requests');
  const before=await records();
  await runs.reconcile(anna,p,b);
  assert.deepEqual(await runs.get(anna,p,run.id),balanced);
  assert.deepEqual(await records(),before);
});

test('Автоподбор при подключении, продление, передача опоздавшей работы, закрепление и лимит попыток',async t=>{
  const h=await setup();
  t.after(h.close);
  const {anna,boris,db,projectId:p,graph,create,ok,fail}=h;
  const runs=projectRuns(graph);
  const run=await runs.start(boris,p,{...idea,requestId:'before-connection',synthesis:undefined});
  const tasks=async()=> (await runs.get(anna,p,run.id)).tasks;
  assert.ok(run.tasks.every(t=>!t.nodeId));
  const a=(await create(anna,'node','Первая')).objectId;
  const b=(await create(anna,'node','Вторая')).objectId;
  const pulse=async(node:string,state:'idle'|'busy'|'stopped',id?:string,version?:number)=>
    heartbeat(db,boris,p,node,{kind:'worker',state,...(id && version && {claim:{taskId:id,version}})});
  await pulse(a,'idle'); await pulse(b,'idle');
  await runs.reconcile(boris,p,a);
  const [first,second]=await tasks();
  assert.deepEqual([first.nodeId,second.nodeId],[a,b]);
  const start=(task:typeof first)=>ok(boris,{op:'work',nodeId:task.nodeId,baseVersion:task.version,objectId:task.id,status:'doing',lease:true});
  await ok(anna,{op:'dispatch',baseVersion:second.version,objectId:second.id,nodeId:b});
  assert.equal((await tasks())[1].automatic,false);
  const mine=await start(first);
  await start((await tasks())[1]);
  await db.query("update run_tasks set lease_until=now()+interval '10 seconds'");
  await pulse(a,'busy',first.id,mine.version);
  assert.equal((await db.query("select 1 from run_tasks where lease_until>now()+interval '60 seconds'")).length,1);
  const expire=()=>db.query("update run_tasks set lease_until=now()-interval '1 second' where lease_until is not null");
  await expire();
  await pulse(a,'busy',first.id,mine.version);
  assert.equal((await fail(boris,{op:'work',status:'done',nodeId:a,objectId:first.id,baseVersion:mine.version,result:'Поздно'})).error.code,'TASK_STATE');
  await pulse(a,'stopped');
  await Promise.all([runs.drain(),runs.drain()]);
  const [moved,pinned]=await tasks();
  assert.equal(moved.nodeId,b);
  assert.equal(moved.id,first.id);
  assert.equal(moved.status,'todo');
  assert.equal(pinned.status,'blocked');
  assert.equal(pinned.nodeId,b);
  assert.equal((await fail(boris,{op:'work',status:'done',nodeId:a,objectId:first.id,baseVersion:mine.version,result:'Старый'})).error.code,'VERSION_CONFLICT');
  for(let i=0;i<2;++i) {
    await start((await tasks())[0]); await expire(); await runs.drain();
  }
  const exhausted=(await tasks())[0];
  assert.equal(exhausted.status,'blocked');
  assert.equal(exhausted.attempts,3);
  const ctrl={requestId:'retry',action:'retry' as const,taskId:pinned.id};
  const retry=await runs.control(anna,p,run.id,ctrl);
  assert.deepEqual(await runs.control(anna,p,run.id,ctrl),retry);
  assert.deepEqual(retry.tasks.map(t=>t.status),['blocked','todo']);
});
