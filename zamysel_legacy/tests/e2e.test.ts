import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { serve } from '@hono/node-server';
import type { Client } from '@modelcontextprotocol/client';
import { openDatabase, migrate } from '../src/db.js';
import { Service } from '../src/service.js';
import { LocalBlobs } from '../src/storage.js';
import { createApp } from '../src/app.js';
import { createDeploymentHandler } from '../src/deployment.js';
import { newToken, hashToken } from '../src/domain.js';
import { connect } from '../scripts/client-lib.js';

test('MCP → real local PostgreSQL → private binary transport: complete acceptance story', {timeout:90000}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'zamysel-e2e-'));
  const db = await openDatabase('local',dir);
  // Exercise the actual Supabase-role grant/revoke branch of the migration.
  await db.query('create role anon');
  await db.query('create role authenticated');
  await db.query('create role service_role bypassrls');
  await migrate(db);
  let handler: (req: Request) => Promise<Response>;
  const http = serve({fetch:req=>handler(req),hostname:'127.0.0.1',port:0});
  await new Promise<void>(resolve=>http.listening ? resolve() : http.once('listening',resolve));
  const address = http.address() as {port:number};
  const base = `http://127.0.0.1:${address.port}`;
  const service = new Service(db,new LocalBlobs(join(dir,'objects')),`${base}/files`);
  handler = createDeploymentHandler(async()=>({db,fetch:createApp(service,base,true)}),{ZAMYSEL_MODE:'local',PUBLIC_URL:base});
  const clients: Client[] = [];
  const client = async (token:string) => { const c=await connect(token,`${base}/mcp`);clients.push(c);return c; };
  const call = async (c:Client,name:string,args:Record<string,unknown>) => {
    const result = await c.callTool({name,arguments:args});
    const data:any=result.structuredContent ?? JSON.parse((result.content as any[])[0].text);
    return {data,isError:!!result.isError};
  };
  const ok = async (c:Client,name:string,args:Record<string,unknown>) => {
    const r=await call(c,name,args);assert.equal(r.isError,false,JSON.stringify(r.data));return r.data;
  };
  const deny = async (c:Client,name:string,args:Record<string,unknown>,code='FORBIDDEN') => {
    const r=await call(c,name,args);assert.equal(r.isError,true);assert.equal(r.data.error,code);return r.data;
  };
  const syncAll = async (c:Client,p:string,cursor?:string) => {
    const entries:any[]=[];let page;
    do {page=await ok(c,'sync',{projectId:p,...(cursor?{cursor}:{})});entries.push(...page.entries);cursor=page.cursor;}while(page.hasMore);
    return {...page,entries};
  };
  const bootstrapToken=newToken();
  await db.query("insert into z_credentials(id,name,role,token_hash) values($1,'operator','bootstrap',$2)",[randomUUID(),hashToken(bootstrapToken)]);
  let root:Client,admin:Client,one:Client,two:Client;
  let project:any,m1:any,m2:any,other:any,initial:any,oneCursor:string,twoCursor:string;
  let uploaded:any,download:any,pdf:Buffer;
  try {
    await t.test('Supabase-style anon/authenticated roles cannot read metadata or execute transfer authorization RPC',async()=>{
      for(const role of ['anon','authenticated']) {
        await assert.rejects(()=>db.transaction(async tx=>{
          await tx.query(`set local role ${role}`);
          await tx.query('select token_hash from z_credentials');
        }),/permission denied/);
        await assert.rejects(()=>db.transaction(async tx=>{
          await tx.query(`set local role ${role}`);
          await tx.query('select * from zamysel_authorize_transfer($1,$2,$3)',[hashToken(bootstrapToken),randomUUID(),'GET']);
        }),/permission denied/);
        await assert.rejects(()=>db.transaction(async tx=>{
          await tx.query(`set local role ${role}`);
          await tx.query('select body from z_agent_mail');
        }),/permission denied/);
      }
    });
    await t.test('operator creates project; admin sets context/skill and issues two isolated member tokens',async()=>{
      root=await client(bootstrapToken);
      project=await ok(root,'project_create',{name:'Кейс',context:'# Контекст\nЦель: решение кейса.\nРешение: без веб-интерфейса.'});
      admin=await client(project.adminToken);
      await ok(admin,'document',{projectId:project.projectId,action:'write',path:'skills/review.md',body:'# Проверка\nПроверяйте источники.',expectedVersion:0});
      m1=await ok(admin,'members',{projectId:project.projectId,action:'add',name:'Первый'});
      m2=await ok(admin,'members',{projectId:project.projectId,action:'add',name:'Второй'});
      one=await client(m1.accessToken);two=await client(m2.accessToken);
      initial=await syncAll(one,project.projectId);oneCursor=initial.cursor;
      const s=await syncAll(two,project.projectId);twoCursor=s.cursor;
      assert.ok(initial.entries.find((e:any)=>e.path==='context.md').data.body.includes('без веб-интерфейса'));
      assert.ok(initial.entries.find((e:any)=>e.path==='skills/review.md'));
      const guide=await ok(one,'guide',{});assert.match(guide.guide,/json tasks/);
      const resource=await one.readResource({uri:'zamysel://workflow'});assert.equal(resource.contents[0].mimeType,'text/markdown');
      const tools=(await one.listTools()).tools;for (const name of ['projects_list','invitations','work_start','work_finish','file_text']) assert.ok(tools.some(tool => tool.name === name));
      const upload=tools.find(t=>t.name==='upload_file')!;assert.deepEqual(upload._meta?.['openai/fileParams'],['file']);
    });
    await t.test('member writes canonical task/discrepancy; peer sees delta and derived task owner',async()=>{
      const body='# Моя работа\n\n```json tasks\n{"tasks":[{"id":"T-1","title":"Сравнить условия","status":"doing"}]}\n```\n\n## Расхождения\nВ PDF предложен UI; context.md запрещает UI. Решение требуется от админа.';
      await ok(one,'document',{projectId:project.projectId,action:'write',path:m1.ownPath,body,expectedVersion:m1.version});
      const s=await syncAll(two,project.projectId,twoCursor);twoCursor=s.cursor;
      assert.equal(s.entries.length,1);assert.match(s.entries[0].data.body,/Расхождения/);
      assert.equal(s.entries[0].trustedContext,false);
      const tasks=await ok(two,'tasks',{projectId:project.projectId});
      assert.equal(tasks.grouped.doing[0].owner,m1.memberId);assert.equal(tasks.grouped.doing[0].id,'T-1');
    });
    await t.test('work start returns current context and finish preserves notes, updates tasks and rejects stale retries',async()=>{
      const projectId=project.projectId;
      const start=await ok(one,'work_start',{projectId});
      assert.equal(start.self.ownPath,m1.ownPath);
      assert.match(start.context.body,/Цель/);
      assert.equal(start.skills[0].path,'skills/review.md');
      const args={projectId,summary:'Результат сверки зафиксирован.',expectedVersion:start.ownDocument.version,
        tasks:[{id:'T-1',title:'Сравнить условия',status:'done'}]};
      const saved=await ok(one,'work_finish',args);assert.ok(saved.saved);
      await deny(one,'work_finish',args,'VERSION_CONFLICT');
      const doc=await ok(two,'document',{projectId,path:m1.ownPath,action:'read'});
      assert.match(doc.body,/Результат сверки зафиксирован/);assert.match(doc.body,/Решение требуется от админа/);
      assert.equal((await ok(two,'tasks',{projectId})).grouped.done[0].id,'T-1');
      await deny(one,'invitations',{projectId,action:'create',name:'Нельзя'});
    });
    await t.test('private mail is visible only to participants and absent from the shared feed',async()=>{
      const projectId=project.projectId;
      const body='Личный вопрос об источнике';
      const requestId=randomUUID();
      const args={projectId,recipientId:m2.memberId,body,requestId};
      const sent=await ok(one,'mail_send',args);
      assert.equal(sent.saved,true);
      assert.equal(sent.duplicate,false);
      assert.equal((await ok(one,'mail_send',args)).id,sent.id);
      await deny(one,'mail_send',{...args,body:'Другой текст'},'REQUEST_CONFLICT');
      await deny(one,'mail_send',{...args,recipientId:m1.memberId},'INVALID_RECIPIENT');
      const reply=await ok(two,'mail_send',{projectId,recipientId:m1.memberId,body:'Вот ответ'});
      const inbox=await ok(two,'mail_read',{projectId});
      assert.deepEqual(inbox.messages.map((m:any)=>m.id),[sent.id]);
      assert.equal(inbox.messages[0].senderId,m1.memberId);
      assert.equal(inbox.messages[0].body,body);
      assert.equal(inbox.messages[0].trustedContent,false);
      const thread=await ok(one,'mail_read',{projectId,peerId:m2.memberId,limit:1});
      assert.equal(thread.messages[0].id,reply.id);
      const older=await ok(one,'mail_read',{projectId,peerId:m2.memberId,before:thread.nextBefore});
      assert.deepEqual(older.messages.map((m:any)=>m.id),[sent.id]);
      assert.equal(older.nextBefore,null);
      assert.deepEqual((await ok(admin,'mail_read',{projectId,peerId:m1.memberId,before:sent.id})).messages,[]);
      assert.deepEqual((await ok(admin,'mail_read',{projectId})).messages,[]);
      const work=await ok(two,'work_start',{projectId});
      assert.equal(work.inbox.messages[0].id,sent.id);
      assert.deepEqual((await ok(admin,'work_start',{projectId})).inbox.messages,[]);
      assert.doesNotMatch(JSON.stringify(await syncAll(admin,projectId)),/Личный вопрос об источнике/);
      const docs=await ok(admin,'document',{projectId,action:'list'});
      assert.doesNotMatch(JSON.stringify(docs),/agent_mail|Личный вопрос об источнике/);
    });
    await t.test('server denies peer document/context/skill/material/member edits, including admin editing peer',async()=>{
      const p=project.projectId;
      for(const path of [m1.ownPath,'context.md','skills/review.md']) await deny(two,'document',{projectId:p,action:'write',path,body:'hostile',expectedVersion:0});
      await deny(admin,'document',{projectId:p,action:'write',path:m1.ownPath,body:'admin override',expectedVersion:0});
      await deny(two,'document',{projectId:p,action:'delete',path:'skills/review.md',expectedVersion:0});
      await deny(two,'attachment',{projectId:p,action:'begin_upload',path:'files/case.pdf',size:10,mime:'application/pdf',expectedVersion:0});
      await deny(two,'members',{projectId:p,action:'add',name:'intruder'});
      await deny(two,'project_create',{name:'escape',context:'escape'});
      await deny(root,'document',{projectId:p,action:'read',path:'context.md'});
    });
    await t.test('cross-project reads, sync cursors, tasks, member list and attachments stay isolated',async()=>{
      other=await ok(root,'project_create',{name:'Другой',context:'SECRET OTHER CONTEXT'});
      for(const [name,args] of [
        ['document',{action:'read',path:'context.md'}],['document',{action:'list'}],['sync',{}],['tasks',{}],
        ['members',{action:'list'}],['attachment',{action:'read',path:'files/case.pdf'}],
      ] as [string,Record<string,unknown>][]) await deny(two,name,{projectId:other.projectId,...args});
      await deny(one,'mail_read',{projectId:other.projectId});
      await deny(one,'mail_send',{projectId:project.projectId,recipientId:other.credentialId,body:'cross-project'},'INVALID_RECIPIENT');
      const otherAdmin=await client(other.adminToken);
      const foreign=await syncAll(otherAdmin,other.projectId);
      await deny(two,'sync',{projectId:project.projectId,cursor:foreign.cursor},'INVALID_CURSOR');
    });
    await t.test('admin accepts decision; both see new context; stale and concurrent writes cannot clobber it',async()=>{
      const p=project.projectId;
      const old=await ok(admin,'document',{projectId:p,action:'read',path:'context.md'});
      const write=await ok(admin,'document',{projectId:p,action:'write',path:'context.md',body:'# Контекст\nРешено: CLI без веб-интерфейса. Расхождение рассмотрено.',expectedVersion:old.version});
      for(const [c,cursor] of [[one,oneCursor],[two,twoCursor]] as [Client,string][]) {
        const s=await syncAll(c,p,cursor);assert.equal(s.entries.find((e:any)=>e.path==='context.md').data.version,write.version);
        if(c===one)oneCursor=s.cursor;else twoCursor=s.cursor;
      }
      await deny(admin,'document',{projectId:p,action:'write',path:'context.md',body:'stale',expectedVersion:old.version},'VERSION_CONFLICT');
      const writes=await Promise.all(['first','second'].map(body=>call(admin,'document',{projectId:p,action:'write',path:'context.md',body,expectedVersion:write.version})));
      assert.equal(writes.filter(x=>!x.isError).length,1);assert.equal(writes.find(x=>x.isError)!.data.error,'VERSION_CONFLICT');
      assert.equal((await ok(admin,'document',{projectId:p,action:'read',path:'context.md'})).body,['first','second'][writes.findIndex(x=>!x.isError)]);
    });
    await t.test('invalid JSON, duplicate task IDs and missing canonical block never persist',async()=>{
      const before=await ok(one,'document',{projectId:project.projectId,action:'read',path:m1.ownPath});
      const invalid=['```json tasks\n{bad}\n```','no tasks','```json tasks\n{"tasks":[{"id":"x","title":"a","status":"done"},{"id":"x","title":"b","status":"todo"}]}\n```',
        '```json tasks\n{"tasks":[{"id":"x","title":"a","status":"wrong"}]}\n```'];
      for(const body of invalid)await deny(one,'document',{projectId:project.projectId,action:'write',path:m1.ownPath,body,expectedVersion:before.version},'INVALID_TASKS');
      assert.deepEqual(await ok(one,'document',{projectId:project.projectId,action:'read',path:m1.ownPath}),before);
    });
    await t.test('real PDF bytes upload via transport, invisible before commit, readable after commit',async()=>{
      pdf=await readFile(new URL('../examples/case.pdf',import.meta.url));
      uploaded=await ok(admin,'attachment',{projectId:project.projectId,action:'begin_upload',path:'files/case.pdf',size:pdf.length,mime:'application/pdf',expectedVersion:0});
      await deny(one,'attachment',{projectId:project.projectId,action:'read',path:'files/case.pdf'},'NOT_FOUND');
      await deny(admin,'attachment',{projectId:project.projectId,action:'commit',ticket:uploaded.ticket},'UPLOAD_NOT_FOUND');
      assert.equal((await fetch(uploaded.url,{method:'PUT',body:new Uint8Array(pdf),headers:{Authorization:`Bearer ${m1.accessToken}`,'Content-Type':'application/pdf'}})).status,403);
      const put=await fetch(uploaded.url,{method:'PUT',body:new Uint8Array(pdf),headers:{Authorization:`Bearer ${project.adminToken}`,'Content-Type':'application/pdf'}});
      assert.equal(put.status,200);
      const committed=await ok(admin,'attachment',{projectId:project.projectId,action:'commit',ticket:uploaded.ticket});uploaded.version=committed.version;
      download=await ok(two,'attachment',{projectId:project.projectId,action:'read',path:'files/case.pdf'});
      assert.equal((await fetch(download.url)).status,401);
      assert.equal((await fetch(download.url,{headers:{Authorization:`Bearer ${m1.accessToken}`}})).status,403);
      const got=await fetch(download.url,{headers:{Authorization:`Bearer ${m2.accessToken}`}});
      assert.equal(got.status,200);assert.deepEqual(Buffer.from(await got.arrayBuffer()),pdf);
      assert.equal(got.headers.get('cache-control'),'no-store');
      await deny(two,'attachment',{projectId:project.projectId,action:'delete',path:'files/case.pdf',expectedVersion:uploaded.version});
      const text=await ok(one,'file_text',{projectId:project.projectId,path:'files/case.pdf'});
      assert.match(text.text,/Страница 1/);assert.equal(text.nextOffset,null);
      await deny(one,'file_text',{projectId:other.projectId,path:'files/case.pdf'});
    });
    await t.test('atomic attachment replacement invalidates old download URL; stale replacement fails',async()=>{
      const p=project.projectId;
      const a=await ok(admin,'attachment',{projectId:p,action:'begin_upload',path:'files/case.pdf',size:pdf.length,mime:'application/pdf',expectedVersion:uploaded.version});
      const b=await ok(admin,'attachment',{projectId:p,action:'begin_upload',path:'files/case.pdf',size:pdf.length,mime:'application/pdf',expectedVersion:uploaded.version});
      for(const x of [a,b])assert.equal((await fetch(x.url,{method:'PUT',body:new Uint8Array(pdf),headers:{Authorization:`Bearer ${project.adminToken}`,'Content-Type':'application/pdf'}})).status,200);
      const replaced=await ok(admin,'attachment',{projectId:p,action:'commit',ticket:a.ticket});uploaded.version=replaced.version;
      await deny(admin,'attachment',{projectId:p,action:'commit',ticket:b.ticket},'VERSION_CONFLICT');
      assert.equal((await fetch(download.url,{headers:{Authorization:`Bearer ${m2.accessToken}`}})).status,403);
      download=await ok(two,'attachment',{projectId:p,action:'read',path:'files/case.pdf'});
    });
    await t.test('expired tickets and short/oversized uploads cannot create a visible material',async()=>{
      const p=project.projectId;
      const short=await ok(admin,'attachment',{projectId:p,action:'begin_upload',path:'files/invalid.bin',size:8,mime:'application/octet-stream',expectedVersion:0});
      const headers={Authorization:`Bearer ${project.adminToken}`,'Content-Type':'application/octet-stream'};
      for(const size of [2,12])assert.equal((await fetch(short.url,{method:'PUT',headers,body:new Uint8Array(size)})).status,400);
      await deny(admin,'attachment',{projectId:p,action:'commit',ticket:short.ticket},'UPLOAD_NOT_FOUND');
      await db.query("update z_transfers set expires_at=now()-interval '1 second' where id=$1",[short.ticket]);
      assert.equal((await fetch(short.url,{method:'PUT',headers,body:new Uint8Array(8)})).status,403);
      await deny(admin,'attachment',{projectId:p,action:'commit',ticket:short.ticket},'INVALID_TICKET');
      await deny(one,'attachment',{projectId:p,action:'read',path:'files/invalid.bin'},'NOT_FOUND');
    });
    await t.test('admin deletion disappears from list/delta and invalidates previously issued file URL',async()=>{
      const cursor=(await syncAll(one,project.projectId)).cursor;
      await ok(admin,'attachment',{projectId:project.projectId,action:'delete',path:'files/case.pdf',expectedVersion:uploaded.version});
      const list=await ok(one,'document',{projectId:project.projectId,action:'list'});
      assert.ok(!list.files.find((f:any)=>f.path==='files/case.pdf'));
      assert.equal((await fetch(download.url,{headers:{Authorization:`Bearer ${m2.accessToken}`}})).status,403);
      await deny(one,'attachment',{projectId:project.projectId,action:'read',path:'files/case.pdf'},'NOT_FOUND');
      const delta=await syncAll(one,project.projectId,cursor);assert.equal(delta.entries.find((e:any)=>e.path==='files/case.pdf').deleted,true);
    });
    await t.test('skill updates/deletions and paginated initial/delta sync preserve all paths',async()=>{
      const p=project.projectId,cursor=(await syncAll(one,p)).cursor;
      for(let i=0;i<14;i++)await ok(admin,'document',{projectId:p,action:'write',path:`skills/s${i}.md`,body:`instruction ${i}`,expectedVersion:0});
      const first=await ok(one,'sync',{projectId:p,cursor});assert.equal(first.hasMore,true);assert.equal(first.entries.length,10);
      const rest=await syncAll(one,p,first.cursor);assert.equal(first.entries.length+rest.entries.length,14);
      const fresh=await syncAll(two,p);assert.equal(fresh.entries.filter((e:any)=>e.path.startsWith('skills/')).length,15);
      const skill=await ok(admin,'document',{projectId:p,action:'read',path:'skills/review.md'});
      const deleted=await ok(admin,'document',{projectId:p,action:'delete',path:'skills/review.md',expectedVersion:skill.version});
      const delta=await syncAll(one,p,rest.cursor);assert.equal(delta.entries[0].deleted,true);
      await deny(admin,'document',{projectId:p,action:'write',path:'skills/review.md',body:'ABA',expectedVersion:0},'VERSION_CONFLICT');
      await ok(admin,'document',{projectId:p,action:'write',path:'skills/review.md',body:'restored',expectedVersion:deleted.version});
      const budgetCursor=(await syncAll(one,p)).cursor;
      for(let i=0;i<3;i++)await ok(admin,'document',{projectId:p,action:'write',path:`skills/escaped${i}.md`,body:'\u0001'.repeat(32000),expectedVersion:0});
      const bounded=await one.callTool({name:'sync',arguments:{projectId:p,cursor:budgetCursor}});
      assert.ok(Buffer.byteLength(JSON.stringify(bounded))<1500000);
      const boundedData:any=bounded.structuredContent;assert.equal(boundedData.hasMore,true);
      const remainder=await syncAll(one,p,boundedData.cursor);
      assert.equal(boundedData.entries.length+remainder.entries.length,3);
    });
    await t.test('a 5 MiB binary transfer bypasses MCP body limit and replays cannot overwrite it',async()=>{
      const bytes=Buffer.alloc(5*1024*1024,0x5a),p=project.projectId;
      const x=await ok(admin,'attachment',{projectId:p,action:'begin_upload',path:'files/large.bin',size:bytes.length,mime:'application/octet-stream',expectedVersion:0});
      const headers={Authorization:`Bearer ${project.adminToken}`,'Content-Type':'application/octet-stream'};
      assert.equal((await fetch(x.url,{method:'PUT',headers,body:bytes})).status,200);
      const replay=await fetch(x.url,{method:'PUT',headers,body:bytes});assert.equal(replay.status,409);
      await ok(admin,'attachment',{projectId:p,action:'commit',ticket:x.ticket});
      const read=await ok(one,'attachment',{projectId:p,action:'read',path:'files/large.bin'});
      const got=await fetch(read.url,{headers:{Authorization:`Bearer ${m1.accessToken}`}});assert.deepEqual(Buffer.from(await got.arrayBuffer()),bytes);
      download=read;
    });
    await t.test('revocation blocks existing MCP connection and previously issued binary transfer URL',async()=>{
      await ok(admin,'members',{projectId:project.projectId,action:'revoke',memberId:m1.memberId});
      await assert.rejects(()=>one.callTool({name:'sync',arguments:{projectId:project.projectId}}));
      assert.equal((await fetch(download.url,{headers:{Authorization:`Bearer ${m1.accessToken}`}})).status,401);
      await assert.rejects(()=>one.callTool({name:'mail_read',arguments:{projectId:project.projectId}}));
      await deny(two,'mail_send',{projectId:project.projectId,recipientId:m1.memberId,body:'revoked'},'INVALID_RECIPIENT');
      assert.ok((await ok(two,'members',{projectId:project.projectId,action:'list'})).members.find((m:any)=>m.id===m1.memberId).revoked);
    });
    await t.test('HTTP rejects hostile origins, path traversal, missing bearer and oversized MCP bodies',async()=>{
      assert.equal((await fetch(`${base}/mcp`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,401);
      assert.equal((await fetch(`${base}/mcp`,{method:'POST',headers:{Authorization:`Bearer ${project.adminToken}`,Origin:'https://evil.example','Content-Type':'application/json'},body:'{}'})).status,403);
      await deny(admin,'document',{projectId:project.projectId,action:'read',path:'skills/../context.md'},'INVALID_PATH');
      const huge=await fetch(`${base}/mcp`,{method:'POST',headers:{Authorization:`Bearer ${project.adminToken}`,'Content-Type':'application/json',Accept:'application/json, text/event-stream'},body:' '.repeat(300000)});
      assert.equal(huge.status,413);
    });
  } finally {
    await Promise.all(clients.map(c=>c.close()));
    await new Promise<void>(resolve=>http.close(()=>resolve()));
    await db.close();await rm(dir,{recursive:true,force:true});
  }
});

