import { createOAuthHandler } from './oauth.js';
import { createWebHandler } from './web.js';
import { serveUi } from './ui-assets.js';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createServer } from './mcp.js';
import { Fault } from './domain.js';
import type { Service } from './service.js';
import { LocalBlobs } from './storage.js';

export function bearer(request: Request) {
  const match = /^Bearer ((?:zam_|zam_oauth_)[A-Za-z0-9_-]{43})$/.exec(request.headers.get('authorization') ?? '');
  if (!match) throw new Fault('UNAUTHORIZED','Нужен Authorization: Bearer <токен>.',{},401);
  return match[1];
}
export function createApp(service: Service, publicUrl: string, local = false, extraOrigins: string[] = []) {
  const origins = new Set([new URL(publicUrl).origin,...extraOrigins]);
  const oauth=createOAuthHandler(service,new URL(publicUrl).origin,local);
  const web=createWebHandler(service,new URL(publicUrl).origin,local);
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    try {
      // Deny mismatched hosts and browser origins before reading credentials/body.
      if (!origins.has(url.origin) || (!url.pathname.startsWith('/oauth/') && !url.pathname.startsWith('/.well-known/') && request.headers.has('origin') && request.headers.get('origin') !== url.origin)) {
        return Response.json({error:'INVALID_ORIGIN'}, {status:403});
      }
      if(url.pathname.startsWith('/oauth/')||url.pathname.startsWith('/.well-known/'))return oauth(request);
      const asset=await serveUi(request); if(asset)return asset;
      if(url.pathname.startsWith('/ui/'))return web(request);
      if (local && url.pathname === '/health' && request.method === 'GET') return Response.json({ok:true});
      const token = bearer(request);
      await service.authenticate(token);
      if (local && url.pathname === '/files') {
        if (!['GET','PUT'].includes(request.method)) return new Response(null,{status:405,headers:{allow:'GET, PUT'}});
        const ticket = url.searchParams.get('ticket');
        if (!ticket || !/^[0-9a-f-]{36}$/.test(ticket)) throw new Fault('INVALID_TICKET','Нужен ticket.');
        const grant = await service.authorizeTransfer(token,ticket,request.method);
        const blobs = service.blobs as LocalBlobs;
        if (request.method === 'PUT') {
          if (!request.body) throw new Fault('INVALID_BODY','Нет байтов файла.');
          if (request.headers.get('content-type') !== grant.mime) throw new Fault('INVALID_MIME','Content-Type не совпадает с объявленным MIME.');
          await blobs.upload(grant.object_key,request.body,grant.size);
          return Response.json({uploaded:true});
        }
        await blobs.info(grant.object_key);
        return new Response(blobs.download(grant.object_key),{headers:{
          'Content-Type':grant.mime,'Content-Length':String(grant.size),'Cache-Control':'no-store',
          'Content-Disposition':'attachment','X-Content-Type-Options':'nosniff',
        }});
      }
      if (!['/mcp','/api/mcp'].includes(url.pathname)) return Response.json({error:'NOT_FOUND'},{status:404});
      const handler = createMcpHandler(() => createServer(service,token,url.origin), {
        legacy:'stateless', responseMode:'auto', maxRequestBodySize:262144,
        onerror:() => console.error('zamysel: protocol_request_error'),
      });
      const response = await handler.fetch(request);
      // Requests are bounded and have no subscriptions/notifications. Buffering
      // the small protocol response lets us close all request-scoped SDK state.
      const body = response.body ? await response.arrayBuffer() : null;
      await handler.close();
      const headers = new Headers(response.headers);
      headers.set('Cache-Control','no-store');
      return new Response(body,{status:response.status,headers});
    } catch (e) {
      const fault = e instanceof Fault ? e : new Fault('INTERNAL_ERROR','Внутренняя ошибка.',{},500);
      if (!(e instanceof Fault)) console.error('zamysel: http_internal_error');
      return Response.json({error:fault.code,message:fault.message,...fault.details},{status:fault.status,
        headers:{'Cache-Control':'no-store',...(fault.status === 401 ? {'WWW-Authenticate':`Bearer resource_metadata="${new URL(publicUrl).origin}/.well-known/oauth-protected-resource/mcp", scope="mcp"`} : {})}});
    }
  };
}

