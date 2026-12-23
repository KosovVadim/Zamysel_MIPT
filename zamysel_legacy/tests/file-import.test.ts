import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {openDatabase,migrate} from '../src/db.js';
import {Service} from '../src/service.js';
import {LocalBlobs} from '../src/storage.js';
import {newToken,hashToken} from '../src/domain.js';
import {validateFileSource,downloadFileSource,FILE_LIMIT} from '../src/file-source.js';
import {serve} from '@hono/node-server';
import {createApp} from '../src/app.js';
import {connect} from '../scripts/client-lib.js';

test('file sources reject arbitrary/internal URLs and bound streamed bytes',async()=>{
 for(const url of ['http://files.oaiusercontent.com/a','https://127.0.0.1/a','https://evil.example/a','https://files.oaiusercontent.com.evil.example/a','https://user:pass@files.oaiusercontent.com/a'])assert.throws(()=>validateFileSource(url));
 const oversized=await downloadFileSource('https://files.oaiusercontent.com/size',async()=>new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(FILE_LIMIT));c.enqueue(new Uint8Array(1));c.close();}})));
 await assert.rejects(new Response(oversized.body).arrayBuffer());
 await assert.rejects(downloadFileSource('https://files.oaiusercontent.com/too-large',async()=>new Response('x',{headers:{'content-length':String(FILE_LIMIT+1)}})));
});
test('agent import stores original bytes, enforces admin/version and is visible to all clients',{timeout:90000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'zamysel-file-import-')),db=await openDatabase('local',dir);const original=globalThis.fetch;let server:ReturnType<typeof serve>|undefined;
 try{
  await migrate(db);const blobs=new LocalBlobs(join(dir,'objects')),service=new Service(db,blobs,'http://127.0.0.1/files');
  const root=newToken();await db.query("insert into z_credentials(id,role,name,token_hash) values($1,'bootstrap','Оператор',$2)",[randomUUID(),hashToken(root)]);
  const p=await service.createProject(root,'Файлы','');const member=await service.members(p.adminToken,p.projectId,'add','Участник') as any;
  const bytes=Buffer.alloc(5*1024*1024,17);let calls=0;
  globalThis.fetch=async(_url,options)=>{if(!String(_url).startsWith('https://files.oaiusercontent.com/'))return original(_url,options);calls++;assert.equal(new Headers(options?.headers).has('Authorization'),false);assert.equal(options?.redirect,'error');return new Response(bytes,{headers:{'content-type':'application/pdf','content-length':String(bytes.length)}});};
  const file={download_url:'https://files.oaiusercontent.com/test?temporary=secret',mime_type:'application/pdf'};
  await assert.rejects(service.uploadFile(member.accessToken,p.projectId,'files/case.pdf',0,file));assert.equal(calls,0);
  await assert.rejects(service.uploadFile(p.adminToken,p.projectId,'files/case.pdf',0,{download_url:'https://127.0.0.1/internal'}));assert.equal(calls,0);
  server=serve({fetch:createApp(service,'http://127.0.0.1',true),hostname:'127.0.0.1',port:0});
  await new Promise<void>(ok=>server!.listening?ok():server!.once('listening',ok));
  const port=(server.address() as any).port;
  // Use the actual origin so host checks remain active.
  server.close();await new Promise<void>(ok=>server!.once('close',ok));
  const origin='http://127.0.0.1:'+port;server=serve({fetch:createApp(service,origin,true),hostname:'127.0.0.1',port});
  await new Promise<void>(ok=>server!.listening?ok():server!.once('listening',ok));
  const mcp=await connect(p.adminToken,origin+'/mcp');
  const result=await mcp.callTool({name:'upload_file',arguments:{projectId:p.projectId,path:'files/case.pdf',expectedVersion:0,file:{...file,file_id:'file_test',file_name:'case.pdf'}}});assert.ok(!result.isError,JSON.stringify(result));
  const stored=result.structuredContent as any;await mcp.close();assert.equal(stored.size,bytes.length);
  const [row]=await db.query<any>('select object_key from z_files where project_id=$1',[p.projectId]);assert.deepEqual(await readFile(join(dir,'objects',row.object_key)),bytes);
  const listed=await service.document(member.accessToken,p.projectId,'list');assert.ok(listed.files?.some((f:any)=>f.path==='files/case.pdf'));
  await assert.rejects(service.uploadFile(p.adminToken,p.projectId,'files/case.pdf',0,file));assert.equal(calls,1);
  await service.attachment(p.adminToken,p.projectId,{action:'delete',path:'files/case.pdf',expectedVersion:stored.version});
  const after=await service.document(member.accessToken,p.projectId,'list');assert.ok(!after.files?.some((f:any)=>f.path==='files/case.pdf'));
 }finally{globalThis.fetch=original;if(server)await new Promise<void>(ok=>server!.close(()=>ok()));await db.close();await rm(dir,{recursive:true,force:true});}
});

test('production importer forwards the project ticket and bearer, never its service key',async()=>{
 const {SupabaseBlobs}=await import('../src/storage.js');const original=globalThis.fetch;
 try{
  let called=false;
  globalThis.fetch=async(url,options)=>{
   called=true;const target=new URL(String(url));assert.equal(target.searchParams.get('ticket'),'ticket-fixture');
   assert.equal(new Headers(options?.headers).get('authorization'),'Bearer project-bearer');
   assert.ok(!JSON.stringify(options).includes('server-service-key'));
   const body=JSON.parse(String(options?.body));assert.equal(body.sourceUrl,'https://files.oaiusercontent.com/input');assert.equal(body.objectKey,undefined);
   return Response.json({size:3,mime:'text/plain'});
  };
  const blobs=new SupabaseBlobs('https://project.supabase.co','server-service-key');
  const result=await blobs.importFile('unused-object-key','https://files.oaiusercontent.com/input','text/plain',{token:'project-bearer',ticket:'ticket-fixture'});
  assert.equal(called,true);assert.equal(result.size,3);
 }finally{globalThis.fetch=original;}
});
