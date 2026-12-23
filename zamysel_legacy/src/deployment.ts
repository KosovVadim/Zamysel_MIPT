import { serveUi } from './ui-assets.js';
import type { Database } from './db.js';
import { deploymentConfiguration } from './config.js';

type Runtime = { db: Database; fetch: (request: Request) => Promise<Response> };

// Only fixed categories leave the server. Driver messages can contain credentials.
function dependencyReason(error: unknown): string {
  const code = error && typeof error === 'object' ? (error as {code?:unknown}).code : undefined;
  switch (code) {
    case '28P01': case '28000': return 'DATABASE_AUTH_FAILED';
    case 'ENOTFOUND': case 'EAI_AGAIN': return 'DATABASE_DNS_FAILED';
    case 'ECONNREFUSED': return 'DATABASE_CONNECTION_REFUSED';
    case 'ETIMEDOUT': case 'CONNECT_TIMEOUT': return 'DATABASE_CONNECTION_TIMEOUT';
    case 'SELF_SIGNED_CERT_IN_CHAIN': case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE': case 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY':
    case 'CERT_HAS_EXPIRED': case 'ERR_TLS_CERT_ALTNAME_INVALID': return 'DATABASE_TLS_FAILED';
    case '42P01': case '3F000': return 'DATABASE_SCHEMA_MISSING';
    case '42501': return 'DATABASE_PERMISSION_DENIED';
    case '53300': return 'DATABASE_CONNECTION_LIMIT';
    default: return 'UNKNOWN_DEPENDENCY_ERROR';
  }
}

/** Liveness and setup diagnostics do not start a DB or allocate local storage. */
export function createDeploymentHandler(getRuntime: () => Promise<Runtime>, env: NodeJS.ProcessEnv = process.env) {
  return async (request: Request): Promise<Response> => {
    const config = deploymentConfiguration(env);
    const url = new URL(request.url);
    const headers = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
    const json = (data: unknown,status = 200) => Response.json(data,{status,headers});
    if (!config.origins.includes(url.origin) || (!url.pathname.startsWith('/oauth/') && !url.pathname.startsWith('/.well-known/') && request.headers.has('origin') && request.headers.get('origin') !== url.origin)) {
      return json({error:'INVALID_ORIGIN'},403);
    }
    const asset=await serveUi(request); if(asset)return asset;
    const health = url.pathname === '/health';
    const ready = url.pathname === '/ready';
    const mcp = url.pathname === '/mcp' || url.pathname === '/api/mcp';
    const localFiles = config.mode === 'local' && !env.VERCEL && url.pathname === '/files';
    if (!health && !ready && !mcp && !localFiles && !url.pathname.startsWith('/ui/') && !url.pathname.startsWith('/oauth/') && !url.pathname.startsWith('/.well-known/')) return json({error:'NOT_FOUND'},404);
    if ((health || ready) && !['GET','HEAD'].includes(request.method)) return new Response(null,{status:405,headers:{...headers,Allow:'GET, HEAD'}});
    const canonical = config.invalid.includes('PUBLIC_URL') ? (config.origins[0] ?? url.origin) : new URL(config.publicUrl).origin;
    const state = {service:'zamysel',live:true,configured:config.configured,
      state:config.configured ? 'configured' : 'setup_required',
      mcp:`${canonical}/mcp`,missing:config.missing,invalid:config.invalid};
    if (health) return request.method === 'HEAD' ? new Response(null,{status:200,headers}) : json(state);
    if (!config.configured) return json({...state,error:'SETUP_REQUIRED',
      message:'Завершите серверную настройку Supabase: задайте или исправьте указанные переменные и повторите деплой. Пользовательские данные пока не принимаются.'},503);
    let stage = 'runtime';
    let database: Database | undefined;
    try {
      const runtime = await getRuntime();
      database=runtime.db;
      if (ready) {
        stage = 'database';
        // Verify schema and network access without reading product contents.
        await runtime.db.query(`select 1 from z_projects p, z_credentials c, z_documents d,
          z_files f, z_changes s, z_transfers t, z_web_sessions ws, z_web_access wa, z_web_transfers wt, z_oauth_tokens ot, z_invitations inv, z_agent_mail am limit 0`);
        return request.method === 'HEAD' ? new Response(null,{status:200,headers}) : json({...state,state:'ready',databaseReady:true});
      }
      stage = 'request';
      return await runtime.fetch(request);
    } catch (error) {
      let reason = dependencyReason(error);
      const connection = stage==='database' && database?.diagnostics ? await database.diagnostics().catch(() => undefined) : undefined;
      if(reason==='DATABASE_DNS_FAILED' && connection?.endpoint==='supabase-direct' && !connection.ipv4 && connection.ipv6) reason='DATABASE_IPV6_ONLY';
      console.error('zamysel: dependency_unavailable', {stage,reason});
      return json({service:'zamysel',error:'DEPENDENCY_UNAVAILABLE',
        stage,reason,connection,
        message:'Проверьте подключение к БД и применение миграций. Секреты не выводятся.'},503);
    }
  };
}

