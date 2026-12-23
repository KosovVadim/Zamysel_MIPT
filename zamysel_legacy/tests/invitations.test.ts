import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {openDatabase,migrate} from '../src/db.js';
import {Service} from '../src/service.js';
import {LocalBlobs} from '../src/storage.js';
import {newToken,hashToken} from '../src/domain.js';
import {createApp} from '../src/app.js';

test('invitation claims are one-use, scoped, cancellable and preserve the same member on re-entry',{timeout:90000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'zamysel-invites-')),db=await openDatabase('local',dir);
 try{
  await migrate(db);const service=new Service(db,new LocalBlobs(join(dir,'objects')),'http://127.0.0.1/files');
  const root=newToken();await db.query("insert into z_credentials(id,role,name,token_hash) values($1,'bootstrap','Оператор',$2)",[randomUUID(),hashToken(root)]);
  const p=await service.createProject(root,'Команда','Контекст'),other=await service.createProject(root,'Другой','');
  const member=await service.members(p.adminToken,p.projectId,'add','Участник') as any;
  await assert.rejects(service.invitations(member.accessToken,p.projectId,{action:'create',name:'Нельзя'}));
  await assert.rejects(service.invitations(p.adminToken,other.projectId,{action:'create',name:'Нельзя'}));
  const invite=await service.invitations(p.adminToken,p.projectId,{action:'create',name:'Анна'}) as any;
  assert.equal((await service.invitationInfo(invite.code)).status,'pending');
  const claims=await Promise.allSettled([service.claimInvitation(invite.code),service.claimInvitation(invite.code)]);assert.equal(claims.filter(r=>r.status==='fulfilled').length,1);
  const claim=(claims.find(r=>r.status==='fulfilled') as PromiseFulfilledResult<any>).value;
  const [session]=await db.query<any>('select credential_id from z_web_sessions where session_hash=$1',[hashToken(claim.sessionToken)]);
  const [ann]=await db.query<any>('select role,project_id,name from z_credentials where id=$1',[session.credential_id]);assert.equal(ann.role,'member');assert.equal(ann.project_id,p.projectId);
  const app=createApp(service,'http://127.0.0.1',true);
  const web=async(path:string,body?:any,origin='http://127.0.0.1')=>app(new Request('http://127.0.0.1/ui/'+path,{method:body===undefined?'GET':'POST',headers:{cookie:'zamysel_session='+claim.sessionToken,Origin:origin,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)}));
  assert.equal((await web('invitations',{project:p.projectId,action:'create',name:'Нельзя'})).status,403);
  assert.equal((await web('attachment',{project:p.projectId,action:'begin_upload',path:'files/no.txt',expectedVersion:0,size:1,mime:'text/plain'})).status,403);
  const snapshot=await (await web('snapshot?project='+p.projectId)).json();assert.equal(snapshot.role,'member');
  const [before]=await db.query<any>('select body,version from z_documents where project_id=$1 and path=$2',[p.projectId,'agents/'+session.credential_id+'.md']);
  const again=await service.invitations(p.adminToken,p.projectId,{action:'create',memberId:session.credential_id}) as any;
  const reentry=await service.claimInvitation(again.code);
  const [newSession]=await db.query<any>('select credential_id from z_web_sessions where session_hash=$1',[hashToken(reentry.sessionToken)]);assert.equal(newSession.credential_id,session.credential_id);
  const [after]=await db.query<any>('select body,version from z_documents where project_id=$1 and path=$2',[p.projectId,'agents/'+session.credential_id+'.md']);assert.deepEqual(after,before);
  const cancel=await service.invitations(p.adminToken,p.projectId,{action:'create',name:'Отменён'}) as any;await service.invitations(p.adminToken,p.projectId,{action:'revoke',id:cancel.id});await assert.rejects(service.claimInvitation(cancel.code));
  const expired=await service.invitations(p.adminToken,p.projectId,{action:'create',name:'Истёк'}) as any;await db.query("update z_invitations set expires_at=now()-interval '1 second' where id=$1",[expired.id]);await assert.rejects(service.claimInvitation(expired.code));
  const renewed=await service.invitations(p.adminToken,p.projectId,{action:'renew',id:expired.id}) as any;assert.equal((await service.invitationInfo(renewed.code)).status,'pending');
  await service.members(p.adminToken,p.projectId,'revoke',undefined,session.credential_id);assert.equal((await web('projects')).status,401);
  const recoveryInvite=await service.invitations(p.adminToken,p.projectId,{action:'create',name:'Проверка восстановления'});
  assert.ok(recoveryInvite.code);
  const postInvite=(path:string,cookie?:string)=>app(new Request('http://127.0.0.1/ui/'+path,{
    method:'POST',headers:{Origin:'http://127.0.0.1','Content-Type':'application/json',...(cookie?{cookie}:{})},
    body:JSON.stringify({code:recoveryInvite.code}),
  }));
  assert.equal((await postInvite('invite-accept')).status,409);
  assert.equal((await service.invitationInfo(recoveryInvite.code)).status,'pending');
  const prepared=await postInvite('invite-prepare');
  const binding=prepared.headers.get('set-cookie')!.split(';')[0];
  const otherBrowser=(await postInvite('invite-prepare')).headers.get('set-cookie')!.split(';')[0];
  const first=await postInvite('invite-accept',binding);
  assert.equal(first.status,200);
  // Simulate losing the response that sets the main session cookie.
  const interrupted=await (await postInvite('invite-info',binding)).json();
  assert.equal(interrupted.canResume,true);
  assert.equal((await (await postInvite('invite-info')).json()).canResume,false);
  assert.equal((await postInvite('invite-accept',otherBrowser)).status,410);
  const retry=await postInvite('invite-accept',binding);
  assert.equal(retry.status,200);
  assert.equal(retry.headers.get('set-cookie'),first.headers.get('set-cookie'));
  const [created]=await db.query<{count:string}>("select count(*) from z_credentials where project_id=$1 and name='Проверка восстановления'",[p.projectId]);
  assert.equal(Number(created.count),1);
  const csrf=await web('invite-accept',{code:renewed.code},'https://evil.example');assert.equal(csrf.status,403);
 }finally{await db.close();await rm(dir,{recursive:true,force:true});}
});
