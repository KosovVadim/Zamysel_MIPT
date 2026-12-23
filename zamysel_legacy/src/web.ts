import { randomUUID, randomBytes } from 'node:crypto';
import type { Sql } from './db.js';
import { Service, type Credential } from './service.js';
import { Fault, hashToken, newToken, AGENT_TEMPLATE } from './domain.js';
import { LocalBlobs } from './storage.js';

const secret = () => randomBytes(32).toString('base64url');
export async function issueWebLogin(service: Service, credentialId: string) {
  const [c] = await service.db.query('select id from z_credentials where id=$1 and not revoked',[credentialId]);
  if (!c) throw new Fault('NOT_FOUND','Доступ не найден.',{},404);
  const code=secret(), id=randomUUID();
  await service.db.transaction(async tx=>{
    await tx.query("insert into z_web_sessions(id,credential_id,login_hash,expires_at) values($1,$2,$3,now()+interval '10 minutes')",[id,credentialId,hashToken(code)]);
    await tx.query('insert into z_web_access(owner_id,credential_id) values($1,$2) on conflict do nothing',[credentialId,credentialId]);
  });
  return {code,expiresInMinutes:10};
}
// The browser never receives an MCP credential. Every service operation still
// rechecks the underlying credential, including inside the project transaction.
class BrowserService extends Service {
  constructor(base:Service,private credentialId:string,private sessionId:string){super(base.db,base.blobs,base.gatewayUrl,base.oauthResource);}
  override async authenticate(_token:string,sql:Sql=this.db):Promise<Credential> {
    const [c]=await sql.query<Credential>(`select c.id,c.project_id,c.role,c.name,c.revoked from z_credentials c
      join z_web_access a on a.credential_id=c.id join z_web_sessions s on s.credential_id=a.owner_id
      join z_credentials root on root.id=s.credential_id
      where c.id=$1 and s.id=$2 and s.session_hash is not null and s.expires_at>now() and not root.revoked and not c.revoked`,[this.credentialId,this.sessionId]);
    if(!c)throw new Fault('UNAUTHORIZED','Войдите снова.',{},401);return c;
  }
}
export function createWebHandler(base:Service,origin:string,local=false) {
  const cookieName=local?'zamysel_session':'__Host-zamysel_session';
  const cookie=(value:string,age:number,name=cookieName)=>`${name}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${local?'':'; Secure'}`;
  const inviteCookieName=(code:string)=>(local?'':'__Host-')+'zamysel_invite_'+hashToken(code).slice(0,24);
  const readCookie=(request:Request,name:string)=>request.headers.get('cookie')?.split(';')
    .map(value=>value.trim()).find(value=>value.startsWith(name+'='))?.slice(name.length+1);
  function preparedToken(request:Request,code:string) {
    const browser=readCookie(request,inviteCookieName(code));
    if (browser && /^[A-Za-z0-9_-]{43}$/.test(browser)) {
      return Buffer.from(hashToken('invite-session:'+code+':'+browser),'hex').toString('base64url');
    }
  }
  return async(request:Request):Promise<Response>=>{
    const url=new URL(request.url);
    const headers:Record<string,string>={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
    const json=(data:unknown,status=200)=>Response.json(data,{status,headers});
    try{
      if(url.origin!==origin)throw new Fault('FORBIDDEN','Недопустимый адрес.',{},403);
      if(!['GET','POST','PUT'].includes(request.method))return json({error:'METHOD_NOT_ALLOWED'},405);
      if(request.method==='POST'&&request.headers.get('origin')!==origin)throw new Fault('FORBIDDEN','Недопустимый источник.',{},403);
      // Local byte transfers use the same ticket capability as the Edge gateway.
      if(local&&url.pathname==='/ui/files'){
        const token=/^Bearer (webt_[A-Za-z0-9_-]{43})$/.exec(request.headers.get('authorization')??'')?.[1];
        const ticket=url.searchParams.get('ticket');
        if(!token||!ticket||!/^[0-9a-f-]{36}$/.test(ticket))throw new Fault('FORBIDDEN','Передача недоступна.',{},403);
        const [g]=await base.db.query<any>('select * from zamysel_web_transfer($1,$2,$3)',[hashToken(token),ticket,request.method]);
        if(!g)throw new Fault('FORBIDDEN','Передача недоступна.',{},403);
        const blobs=base.blobs as LocalBlobs;
        if(request.method==='PUT'){
          if(!request.body||request.headers.get('content-type')!==g.mime)throw new Fault('INVALID_BODY','Неверный файл.');
          await blobs.upload(g.object_key,request.body,g.size);return json({uploaded:true});
        }
        return new Response(blobs.download(g.object_key),{headers:{...headers,'Content-Type':g.mime,'Content-Disposition':'attachment'}});
      }
      let body:any={};
      if(request.method==='POST'){
        if(request.headers.get('content-type')!=='application/json')throw new Fault('INVALID_BODY','Нужен JSON.');
        const reader=request.body?.getReader();let bytes=0,chunks:Uint8Array[]=[];
        if(reader)while(true){const {value,done}=await reader.read();if(done)break;bytes+=value.length;if(bytes>8192){await reader.cancel();throw new Fault('TOO_LARGE','Слишком большой запрос.',{},413);}chunks.push(value);}
        try{body=JSON.parse(Buffer.concat(chunks).toString());}catch{throw new Fault('INVALID_BODY','Неверный JSON.');}
      }
      if(url.pathname==='/ui/invite-info'&&request.method==='POST') {
        const code=String(body.code??'');
        const info=await base.invitationInfo(code);
        if(info.status==='used'){
          const [same]=await base.db.query('select s.id from z_web_sessions s join z_credentials c on c.id=s.credential_id where s.session_hash=$1 and s.credential_id=$2 and s.expires_at>now() and not c.revoked',
            [hashToken(readCookie(request,cookieName)??''),info.memberId]);
          const token=preparedToken(request,code);
          const [recovery]=token&&!same ? await base.db.query(`select s.id from z_web_sessions s
            join z_credentials c on c.id=s.credential_id join z_invitations i on i.member_id=c.id
            where s.session_hash=$1 and i.token_hash=$2 and i.expires_at>now() and s.expires_at>now() and not c.revoked`,
            [hashToken(token),hashToken(code)]) : [];
          return json({...info,alreadyJoined:!!same,canResume:!!recovery,memberId:undefined});
        }return json(info);
      }
      if(url.pathname==='/ui/invite-prepare'&&request.method==='POST') {
        const code=String(body.code??'');
        const info=await base.invitationInfo(code);
        if(info.status==='pending'&&!preparedToken(request,code)){
          headers['Set-Cookie']=cookie(secret(),172800,inviteCookieName(code));
        }
        return json({ok:true});
      }
      if(url.pathname==='/ui/invite-accept'&&request.method==='POST') {
        const code=String(body.code??'');
        const token=preparedToken(request,code);
        if(!token)throw new Fault('INVITE_BROWSER_REQUIRED','Браузер не сохранил данные входа. Откройте ссылку в обычном браузере и повторите попытку.',{},409);
        const result=await base.claimInvitation(code,token);
        headers['Set-Cookie']=cookie(result.sessionToken,604800);
        return json({projectId:result.projectId});
      }
      if(url.pathname==='/ui/login'&&request.method==='POST'){
        if(typeof body.code!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(body.code))throw new Fault('UNAUTHORIZED','Код неверен или истёк.',{},401);
        const token=secret();
        const rows=await base.db.query(`update z_web_sessions s set login_hash=null,session_hash=$2,expires_at=now()+interval '7 days'
          where login_hash=$1 and expires_at>now() and exists(select 1 from z_credentials c where c.id=s.credential_id and not c.revoked) returning id`,[hashToken(body.code),hashToken(token)]);
        if(!rows.length)throw new Fault('UNAUTHORIZED','Код неверен или истёк.',{},401);
        headers['Set-Cookie']=cookie(token,604800);return json({ok:true});
      }
      const token=request.headers.get('cookie')?.split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1);
      const [session]=await base.db.query<any>(`select s.id,s.credential_id,c.role from z_web_sessions s join z_credentials c on c.id=s.credential_id
        where session_hash=$1 and s.expires_at>now() and not c.revoked`,[hashToken(token??'')]);
      if(!session)throw new Fault('UNAUTHORIZED','Войдите по одноразовому коду.',{},401);
      if(url.pathname==='/ui/logout'&&request.method==='POST'){
        await base.db.query('delete from z_web_sessions where id=$1',[session.id]);headers['Set-Cookie']=cookie('',0);return json({ok:true});
      }
      if (url.pathname === '/ui/owner-connections') {
        if (session.role !== 'bootstrap') throw new Fault('FORBIDDEN', 'Доступно только владельцу.', {}, 403);
        if (request.method === 'GET') {
          const connections = await base.db.query(`select g.id,c.name from z_oauth_grants g
            join z_oauth_clients c on c.id=g.client_id
            where g.owner_id=$1 and g.credential_id=g.owner_id and not g.revoked
            and exists(select 1 from z_oauth_tokens t where t.grant_id=g.id
              and (t.expires_at>now() or (not t.refresh_used and t.refresh_expires_at>now())))
            order by c.name,g.id`, [session.credential_id]);
          return json({connections});
        }
        if (request.method === 'POST' && typeof body.id === 'string' && /^[a-f0-9-]{36}$/.test(body.id)) {
          await base.db.query(`update z_oauth_grants set revoked=true where id::text=$1
            and owner_id=$2 and credential_id=owner_id`, [body.id,session.credential_id]);
          return json({ok:true});
        }
        return json({error:'INVALID_CONNECTION'},400);
      }
      if(url.pathname==='/ui/projects'&&request.method==='GET'){
        const projects=await base.db.query(`select p.id,p.name,c.role from z_projects p join z_credentials c on c.project_id=p.id
          join z_web_access a on a.credential_id=c.id where a.owner_id=$1 and not c.revoked order by p.name`,[session.credential_id]);
        return json({projects,canCreate:session.role==='bootstrap'});
      }
      if(url.pathname==='/ui/projects'&&request.method==='POST'){
        if(typeof body.name!=='string'||!body.name.trim()||body.name.length>75)throw new Fault('INVALID_NAME','Укажите название до 75 символов.');
        const service=new BrowserService(base,session.credential_id,session.id);
        const p=await service.createProject('',body.name.trim(),'');
        return json({id:p.projectId,name:body.name.trim(),role:'admin'});
      }
      const project=url.searchParams.get('project')??body.project;
      if(typeof project!=='string')throw new Fault('INVALID_PROJECT','Укажите проект.');
      const [access]=await base.db.query<any>(`select c.id,c.role from z_credentials c join z_web_access a on a.credential_id=c.id
        where a.owner_id=$1 and c.project_id=$2 and not c.revoked`,[session.credential_id,project]);
      if(!access)throw new Fault('FORBIDDEN','Проект недоступен.',{},403);
      const service=new BrowserService(base,access.id,session.id);
      if(url.pathname==='/ui/invitations'&&request.method==='POST') {
        if(!['list','create','renew','revoke'].includes(body.action))throw new Fault('INVALID_ACTION','Действие недоступно.');
        const result=await service.invitations('',project,{action:body.action,name:body.name,memberId:body.memberId,id:body.id,requestKey:body.requestKey}) as any;
        if(result.code){const {code,...safe}=result;return json({...safe,url:origin+'/#invite='+code});}return json(result);
      }
      if(url.pathname==='/ui/members'&&request.method==='POST') {
        if(body.action!=='revoke')throw new Fault('INVALID_ACTION','Действие недоступно.');
        return json(await service.members('',project,'revoke',undefined,body.memberId));
      }
      if(url.pathname==='/ui/snapshot'&&request.method==='GET'){
        return json(await service.snapshot('',project));
      }
      if(url.pathname==='/ui/attachment'&&request.method==='POST'){
        if(!['begin_upload','commit','read'].includes(body.action))throw new Fault('FORBIDDEN','Действие недоступно.',{},403);
        const grant=await service.attachment('',project,{action:body.action,path:body.path,size:body.size,mime:body.mime,expectedVersion:body.expectedVersion,ticket:body.ticket}) as any;
        if(grant.ticket&&grant.url){
          const capability='webt_'+secret();
          await base.db.query('insert into z_web_transfers(ticket,session_id,token_hash) values($1,$2,$3)',[grant.ticket,session.id,hashToken(capability)]);
          return json({...grant,url:local?`${origin}/ui/files?ticket=${grant.ticket}`:grant.url,transferToken:capability,authorization:undefined});
        }return json(grant);
      }
      return json({error:'NOT_FOUND'},404);
    }catch(error){
      if(error instanceof Fault)return json({error:error.code,message:error.message},error.status);
      console.error('zamysel: web_request_failed');return json({error:'DEPENDENCY_UNAVAILABLE',message:'Сервис временно недоступен. Проверьте /ready.'},503);
    }
  };
}

// CLI-only recovery/provisioning, requiring a direct operator DB connection.
export async function issueProjectAccess(service:Service,project:string){
 const id=randomUUID(),token=newToken();
 await service.db.transaction(async tx=>{
  const [p]=await tx.query<{revision:number}>('update z_projects set revision=revision+1 where id=$1 returning revision',[project]);
  if(!p)throw new Fault('NOT_FOUND','Проект не найден.',{},404);
  await tx.query("insert into z_credentials(id,project_id,role,name,token_hash) values($1,$2,'admin','Оператор MCP',$3)",[id,project,hashToken(token)]);
  const path='agents/'+id+'.md';
  await tx.query('insert into z_documents(project_id,path,body,version) values($1,$2,$3,$4)',[project,path,AGENT_TEMPLATE,p.revision]);
  await tx.query('insert into z_changes(project_id,revision,path,deleted) values($1,$2,$3,false)',[project,p.revision,path]);
  const [next]=await tx.query<{revision:number}>('update z_projects set revision=revision+1 where id=$1 returning revision',[project]);
  await tx.query('insert into z_changes(project_id,revision,path,deleted) values($1,$2,$3,false)',[project,next.revision,'members/'+id]);
 });return {projectId:project,credentialId:id,adminToken:token,ownPath:'agents/'+id+'.md'};
}
