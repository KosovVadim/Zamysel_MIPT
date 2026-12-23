import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {Service} from './service.js';
import {Fault,hashToken} from './domain.js';
const random=()=>randomBytes(32).toString('base64url');
const invalid=()=>new Fault('invalid_grant','Код недействителен или доступ отозван.');
export function oauthMetadata(origin:string){return {
 issuer:origin,authorization_endpoint:origin+'/oauth/authorize',token_endpoint:origin+'/oauth/token',registration_endpoint:origin+'/oauth/register',revocation_endpoint:origin+'/oauth/revoke',
 response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none'],scopes_supported:['mcp'],
};}
export function protectedMetadata(origin:string){return {resource:origin+'/mcp',authorization_servers:[origin],bearer_methods_supported:['header'],scopes_supported:['mcp'],resource_name:'Замысел'};}
export async function oauthSession(service:Service,request:Request,local:boolean){
 const name=local?'zamysel_session':'__Host-zamysel_session';
 const cookie=request.headers.get('cookie')?.split(';').map(v=>v.trim()).find(v=>v.startsWith(name+'='))?.slice(name.length+1);
 const [s]=await service.db.query<{id:string;credential_id:string}>(`select s.id,s.credential_id from z_web_sessions s join z_credentials c on c.id=s.credential_id where session_hash=$1 and s.expires_at>now() and not c.revoked`,[hashToken(cookie??'')]);
 if(!s)throw new Fault('UNAUTHORIZED','Войдите в Замысел.',{},401);return s;
}
export function createOAuthHandler(service:Service,origin:string,local:boolean){
 const resource=origin+'/mcp';
 return async(request:Request):Promise<Response>=>{
  const url=new URL(request.url),path=url.pathname;
  const headers={'Cache-Control':'no-store','Access-Control-Allow-Origin':'*','X-Content-Type-Options':'nosniff'};
  const json=(body:unknown,status=200)=>Response.json(body,{status,headers});
  try{
   if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{...headers,'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type, Authorization'}});
   if(request.method==='GET'&&path==='/.well-known/oauth-authorization-server')return json(oauthMetadata(origin));
   if(request.method==='GET'&&['/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource/mcp'].includes(path))return json(protectedMetadata(origin));
   let body:any={};
   if(request.method==='POST'){
    const reader=request.body?.getReader();let length=0;const chunks:Uint8Array[]=[];
    if(reader)while(true){const r=await reader.read();if(r.done)break;length+=r.value.length;if(length>16384){await reader.cancel();return json({error:'invalid_request'},413);}chunks.push(r.value);}
    const raw=Buffer.concat(chunks).toString();
    const contentType=request.headers.get('content-type')?.split(';')[0];
    if(contentType==='application/json')body=JSON.parse(raw);
    else if(contentType==='application/x-www-form-urlencoded')body=Object.fromEntries(new URLSearchParams(raw));
    else return json({error:'invalid_request'},400);
   }
   if(path==='/oauth/register'&&request.method==='POST'){
    if(!Array.isArray(body.redirect_uris)||!body.redirect_uris.length||body.redirect_uris.length>5)return json({error:'invalid_redirect_uri'},400);
    for(const value of body.redirect_uris){if(typeof value!=='string'||value.length>2048)return json({error:'invalid_redirect_uri'},400);const u=new URL(value);if(u.hash||u.username||u.password||!(u.protocol==='https:'||(local&&u.protocol==='http:'&&u.hostname==='127.0.0.1')))return json({error:'invalid_redirect_uri'},400);}
    if(body.token_endpoint_auth_method&&body.token_endpoint_auth_method!=='none')return json({error:'invalid_client_metadata'},400);
    if(body.grant_types&&(!Array.isArray(body.grant_types)||body.grant_types.some((g:unknown)=>!['authorization_code','refresh_token'].includes(String(g)))))return json({error:'invalid_client_metadata'},400);
    const name=typeof body.client_name==='string'?body.client_name.slice(0,120):'MCP-клиент';
    const [existing]=await service.db.query<{id:string}>('select id from z_oauth_clients where name=$1 and redirect_uris=$2::jsonb',[name,JSON.stringify(body.redirect_uris)]);
    const id=existing?.id??randomUUID();
    if(!existing){const [count]=await service.db.query<{count:string}>('select count(*) from z_oauth_clients');if(Number(count.count)>2000)return json({error:'temporarily_unavailable'},429);await service.db.query('insert into z_oauth_clients(id,name,redirect_uris) values($1,$2,$3)',[id,name,JSON.stringify(body.redirect_uris)]);}
    return json({client_id:id,client_name:name,redirect_uris:body.redirect_uris,token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']},201);
   }
   if(path==='/oauth/authorize'&&request.method==='GET'){
    const p=url.searchParams;const [client]=await service.db.query<any>('select * from z_oauth_clients where id=$1',[p.get('client_id')]);
    if(!client||!client.redirect_uris.includes(p.get('redirect_uri')))return json({error:'invalid_request'},400);
    if(p.get('response_type')!=='code'||p.get('code_challenge_method')!=='S256'||!(/^[A-Za-z0-9_-]{43}$/.test(p.get('code_challenge')??'')))return json({error:'invalid_request',error_description:'S256 PKCE required'},400);
    if(p.has('resource')&&p.get('resource')!==resource)return json({error:'invalid_target'},400);
    if(p.has('scope')&&p.get('scope')!=='mcp')return json({error:'invalid_scope'},400);
    const id=random();await service.db.query("insert into z_oauth_requests(id,client_id,redirect_uri,state,challenge,resource,expires_at) values($1,$2,$3,$4,$5,$6,now()+interval '15 minutes')",[id,client.id,p.get('redirect_uri'),p.get('state')??'',p.get('code_challenge'),resource]);
    return Response.redirect(origin+'/?oauth_request='+id,303);
   }
   if(path==='/oauth/consent-info'&&request.method==='GET'){
    const session=await oauthSession(service,request,local);
    const [pending]=await service.db.query<any>('select r.*,c.name from z_oauth_requests r join z_oauth_clients c on c.id=r.client_id where r.id=$1 and not r.used and r.expires_at>now()',[url.searchParams.get('id')]);if(!pending)throw invalid();
    const projects=await service.db.query('select p.id,p.name,c.role from z_projects p join z_credentials c on c.project_id=p.id join z_web_access a on a.credential_id=c.id where a.owner_id=$1 and not c.revoked order by p.name',[session.credential_id]);
    const [owner]=await service.db.query("select id from z_credentials where id=$1 and role='bootstrap' and not revoked",[session.credential_id]);
    return json({name:pending.name,redirectOrigin:new URL(pending.redirect_uri).origin,projects,canGrantOwner:!!owner});
   }
   if(path==='/oauth/consent'&&request.method==='POST'){
    if(request.headers.get('origin')!==origin)return json({error:'invalid_request'},403);
    const session=await oauthSession(service,request,local);
    const result=await service.db.transaction(async tx=>{
     const [pending]=await tx.query<any>('select * from z_oauth_requests where id=$1 and not used and expires_at>now() for update',[body.id]);if(!pending)throw invalid();
     const target=new URL(pending.redirect_uri);target.searchParams.set('state',pending.state);
     if(body.approve!==true){await tx.query('update z_oauth_requests set used=true where id=$1',[body.id]);target.searchParams.set('error','access_denied');return target.toString();}
     if (body.project === 'owner' && body.confirmOwner !== true) throw new Fault('FORBIDDEN','Подтвердите доступ владельца.',{},403);
     const [access]=await tx.query<{id:string}>(`select c.id from z_web_access a
       join z_credentials c on c.id=a.credential_id join z_web_sessions s on s.credential_id=a.owner_id
       join z_credentials root on root.id=s.credential_id
       where s.id=$1 and s.expires_at>now() and s.session_hash is not null and not root.revoked
       and a.owner_id=$2 and not c.revoked
       and (($3='owner' and c.id=root.id and c.role='bootstrap') or c.project_id::text=$3)
       order by (c.role='admin') desc,c.id limit 1`,[session.id,session.credential_id,body.project]);
     if(!access)throw new Fault('FORBIDDEN','Выбранный доступ недоступен.',{},403);
     const grant=randomUUID(),code=random();await tx.query('insert into z_oauth_grants(id,client_id,owner_id,credential_id,resource) values($1,$2,$3,$4,$5)',[grant,pending.client_id,session.credential_id,access.id,resource]);
     await tx.query("insert into z_oauth_codes(hash,request_id,grant_id,expires_at) values($1,$2,$3,now()+interval '5 minutes')",[hashToken(code),pending.id,grant]);await tx.query('update z_oauth_requests set used=true where id=$1',[pending.id]);target.searchParams.set('code',code);return target.toString();
    });return json({redirect:result});
   }
   if(path==='/oauth/token'&&request.method==='POST'){
    if(body.resource&&body.resource!==resource)return json({error:'invalid_target'},400);
    if(request.headers.has('authorization')||body.client_secret)return json({error:'invalid_client'},401);
    if(!['authorization_code','refresh_token'].includes(body.grant_type))return json({error:'unsupported_grant_type'},400);
    // Return an error after committing refresh-replay revocation.
    const result=await service.db.transaction(async tx=>{
     let grantId:string;
     if(body.grant_type==='authorization_code'){
      const [code]=await tx.query<any>(`select c.*,r.client_id,r.redirect_uri,r.challenge from z_oauth_codes c join z_oauth_requests r on r.id=c.request_id where c.hash=$1 and not c.used and c.expires_at>now() for update of c`,[hashToken(String(body.code??''))]);
      if(!code||code.client_id!==body.client_id||code.redirect_uri!==body.redirect_uri||!(/^[A-Za-z0-9._~-]{43,128}$/.test(body.code_verifier??''))||createHash('sha256').update(body.code_verifier).digest('base64url')!==code.challenge)throw invalid();
      await tx.query('update z_oauth_codes set used=true where hash=$1',[code.hash]);grantId=code.grant_id;
     }else{
      const [token]=await tx.query<any>(`select t.*,g.client_id from z_oauth_tokens t join z_oauth_grants g on g.id=t.grant_id where refresh_hash=$1 and refresh_expires_at>now() for update of t`,[hashToken(String(body.refresh_token??''))]);
      if(!token||token.client_id!==body.client_id)throw invalid();
      if(token.refresh_used){await tx.query('update z_oauth_grants set revoked=true where id=$1',[token.grant_id]);return {error:'invalid_grant'};}
      await tx.query('update z_oauth_tokens set refresh_used=true where id=$1',[token.id]);grantId=token.grant_id;
     }
     const [grant]=await tx.query<any>(`select g.id from z_oauth_grants g join z_credentials c on c.id=g.credential_id join z_credentials owner on owner.id=g.owner_id join z_web_access a on a.owner_id=g.owner_id and a.credential_id=c.id where g.id=$1 and not g.revoked and not c.revoked and not owner.revoked and g.resource=$2 for update of g`,[grantId,resource]);if(!grant)throw invalid();
     const access='zam_oauth_'+random(),refresh='zam_refresh_'+random();
     await tx.query("insert into z_oauth_tokens(id,grant_id,access_hash,refresh_hash,expires_at,refresh_expires_at) values($1,$2,$3,$4,now()+interval '1 hour',now()+interval '30 days')",[randomUUID(),grantId,hashToken(access),hashToken(refresh)]);
     return {access_token:access,refresh_token:refresh,token_type:'Bearer',expires_in:3600,scope:'mcp'};
    });return json(result,'error' in result?400:200);
   }
   if(path==='/oauth/revoke'&&request.method==='POST'){
    await service.db.query(`update z_oauth_grants set revoked=true where client_id=$1 and id in(select grant_id from z_oauth_tokens where access_hash=$2 or refresh_hash=$2)`,[body.client_id,hashToken(String(body.token??''))]);return json({});
   }
   return json({error:'not_found'},404);
  }catch(e){if(e instanceof Fault)return json({error:e.code,error_description:e.message},e.status);console.error('zamysel: oauth_request_failed');return json({error:'invalid_request'},400);}
 };
}
