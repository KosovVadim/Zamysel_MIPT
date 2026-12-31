import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setup} from './helpers.ts';
import {createApp} from '../src/app.ts';
import {mostJobs} from '../src/most-jobs.ts';
import {tmpdir} from 'node:os';

test('MOST queue: delegation, per-agent FIFO, rollback, replay, restart and revoke',async t=>{
  const w=await setup(),origin='http://localhost',path='/most/'+w.projectId;
  const app=await createApp({db:w.db,publicUrl:origin,secret:'test',filesDir:tmpdir(),embedder:null});
  t.after(async()=>{await app.files.stop();await w.close();});
  const cookie='zamysel_session='+await app.access.openSession(w.boris.userId);
  const api=(url:string,body?:object,headers:Record<string,string>={})=>app.fetch(new Request(origin+path+url,{
    headers:{...headers,'Content-Type':'application/json'},method:body?'POST':'GET',body:body?JSON.stringify(body):undefined}));
  const device=(action:string,data={})=>api('/device',{action,...data},{cookie,origin});
  async function pair(automation=true){
    const {nonce}=await (await device('issue')).json();
    const code=/Код подключения: (\d{8})/.exec(await (await api('?connect='+nonce)).text())![1];
    const {pairingId}=await (await device('approve',{code,automation})).json();
    assert.ok((await api('?project='+nonce)).ok);
    const headers={'Most-Project':nonce};
    return {pairingId,
      submit:(body:object)=>api('?action=enqueue',body,headers),
      jobs:()=>api('?action=jobs',undefined,headers),
      enqueue:(requestId:string,draft:unknown)=>api('?action=enqueue',{requestId,draft},headers),
      save:(requestId:string,draft:unknown)=>api('?action=save',{requestId,draft},headers),
      job:(id:string)=>api('?action=job&jobId='+id,undefined,headers),
      html:(id:string)=>api('?project='+nonce+'&action=job&jobId='+id),
      cancel:(jobId:string)=>api('?action=cancel',{jobId},headers)};
  }
  const a=await pair(), b=await pair(), basic=await pair(false);
  const card={type:'task',title:'Первая'};
  const objects=()=>w.db.query('select id,title,updated_by from objects where project_id=$1 and type=$2',[w.projectId,'task']);
  assert.equal((await basic.enqueue('basic',card)).status,403);
  assert.equal((await a.enqueue('bad',{type:'node',title:'wrong'})).status,422);
  const first=await a.enqueue('one',card);
  assert.equal(first.status,202,await first.clone().text());
  const job=await first.json();
  assert.equal(job.state,'queued');
  assert.match(await (await a.html(job.jobId)).text(),/Проверить исполнение/);
  assert.equal((await b.job(job.jobId)).status,404);
  assert.equal((await b.cancel(job.jobId)).status,404);
  assert.equal((await a.enqueue('one',{...card,title:'Подмена'})).status,409);
  assert.equal((await (await a.enqueue('one',card)).json()).jobId,job.jobId);
  assert.equal((await a.save('one',card)).status,409);
  const second=await (await a.enqueue('two',{...card,title:'Вторая'})).json();
  const other=await (await b.enqueue('one',{...card,title:'Третья'})).json();
  assert.equal((await objects()).length,0);
  const restart=mostJobs(app.graph);
  assert.equal(await restart.drain(),2);
  assert.equal((await (await a.job(second.jobId)).json()).state,'queued');
  assert.equal((await (await b.job(other.jobId)).json()).state,'done');
  const done=await (await a.job(job.jobId)).json();
  assert.equal(done.state,'done',JSON.stringify(done));
  assert.equal((await (await a.enqueue('one',card)).json()).state,'done');
  assert.equal((await a.cancel(job.jobId)).status,409);
  const cancelled=await (await a.cancel(second.jobId)).json();
  assert.equal(cancelled.state,'cancelled');
  const patch={type:'task',id:done.receipt.results[0].objectId,version:'1',status:'done'};
  const change=await (await a.enqueue('edit',patch)).json();
  await Promise.all([restart.drain(),app.jobs.drain()]);
  assert.equal((await (await a.job(change.jobId)).json()).state,'done');
  const failed=await (await a.enqueue('conflict',[{...card,title:'Откатить'},patch])).json();
  await restart.drain();
  const result=await (await a.job(failed.jobId)).json();
  assert.equal(result.state,'failed');
  assert.equal(result.receipt.error.code,'VERSION_CONFLICT');
  assert.equal((await objects()).length,2);
  assert.ok((await objects()).every(o=>o.updated_by===w.borisId));
  const call={tool:'query',args:{mode:'list'}};
  assert.equal((await basic.submit({requestId:'blocked',call})).status,403);
  assert.equal((await a.submit({requestId:'foreign',call:{tool:'query',args:{projectId:w.projectId}}})).status,403);
  const illegal=await (await a.submit({requestId:'mut',call:{tool:'mutate',args:{operations:[]}}})).json();
  await app.jobs.drain();
  assert.equal((await (await a.job(illegal.jobId)).json()).receipt.error.code,'PROJECT_SCOPE');
  const afterCursor=(await app.graph.manifest(w.boris,w.projectId)).cursor;
  const trigger={requestId:'observe',call,afterCursor};
  const watch=await (await a.submit(trigger)).json();
  assert.equal((await (await a.submit(trigger)).json()).jobId,watch.jobId);
  await app.jobs.drain();
  assert.equal((await (await a.job(watch.jobId)).json()).state,'queued');
  assert.equal((await (await a.jobs()).json()).items[0].jobId,watch.jobId);
  assert.ok(!(await (await b.jobs()).json()).items.some((item:any)=>item.jobId===watch.jobId));
  assert.equal((await b.save('signal',{type:'note',title:'Сигнал'})).status,200);
  await w.db.query('update most_jobs set ready_at=now() where id=$1',[watch.jobId]);
  await app.jobs.drain();
  const report=await (await a.job(watch.jobId)).json();
  assert.equal(report.state,'done',JSON.stringify(report));
  assert.ok(report.receipt.result.items.some((o:any)=>o.title==='Сигнал'));
  const scheduled=await (await a.submit({requestId:'scheduled',draft:{type:'note',title:'Ответ'},afterCursor})).json();
  await Promise.all([app.jobs.drain(),app.jobs.drain()]);
  assert.equal((await (await a.job(scheduled.jobId)).json()).state,'done');
  assert.equal((await w.db.query("select id from objects where title='Ответ'")).length,1);
  const pending=await (await a.enqueue('last',card)).json();
  await device('revoke');
  assert.equal(await restart.drain(),0);
  assert.equal((await a.job(pending.jobId)).status,401);
  assert.equal((await objects()).length,2);
});
