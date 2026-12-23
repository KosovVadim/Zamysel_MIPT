import {downloadFileSource} from '../../../src/file-source.ts';
// Supabase Edge runtime (Deno). No Vercel request carries file bytes.
// No external dependencies, no request/token/body logging.
const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const privilegedHeaders = { authorization:`Bearer ${serviceKey}`, apikey:serviceKey };
const bucket = 'zamysel-private';
const response = (error: string, status: number) => Response.json({error},{status,headers:{'Cache-Control':'no-store'}});

const allowedOrigins = new Set(['https://zamysel-five.vercel.app', ...(Deno.env.get('WEB_ORIGINS') ?? '').split(',').filter(Boolean)]);
Deno.serve(async (request: Request) => {
 const origin=request.headers.get('origin');
 if(origin && !allowedOrigins.has(origin))return response('FORBIDDEN',403);
 const cors=origin?{'Access-Control-Allow-Origin':origin,'Vary':'Origin'}:{};
 const result=await transfer(request);
 const headers=new Headers(result.headers); for(const [k,v] of Object.entries(cors))headers.set(k,v);
 return new Response(result.body,{status:result.status,headers});
});
async function transfer(request:Request):Promise<Response>{
  try {
    const importing=request.method==='POST'&&new URL(request.url).searchParams.get('action')==='import';
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{'Access-Control-Allow-Methods':'GET, PUT, OPTIONS','Access-Control-Allow-Headers':'authorization, content-type','Access-Control-Max-Age':'600'}});
    if (!importing&&!['GET','PUT'].includes(request.method)) return response('METHOD_NOT_ALLOWED',405);
    const token = /^Bearer ((?:zam_|zam_oauth_|webt_)[A-Za-z0-9_-]{43})$/.exec(request.headers.get('authorization') ?? '')?.[1];
    if (!token) return response('UNAUTHORIZED',401);
    const ticket = new URL(request.url).searchParams.get('ticket');
    if (!ticket || !/^[0-9a-f-]{36}$/.test(ticket)) return response('INVALID_TICKET',400);
    const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
    const hash = Array.from(new Uint8Array(digest),b => b.toString(16).padStart(2,'0')).join('');
    const authorization = await fetch(`${supabaseUrl}/rest/v1/rpc/${token.startsWith('webt_')?'zamysel_web_transfer':'zamysel_authorize_transfer'}`,{
      method:'POST', headers:{...privilegedHeaders,'Content-Type':'application/json'},
      body:JSON.stringify({p_hash:hash,p_ticket:ticket,p_method:importing?'PUT':request.method}), redirect:'error',
    });
    if (!authorization.ok) return response('UNAVAILABLE',503);
    const [grant] = await authorization.json();
    if (!grant) return response('FORBIDDEN',403);
    if(importing){
      const raw=await request.text();if(raw.length>12000)return response('INVALID_BODY',413);
      const {sourceUrl,mime}=JSON.parse(raw);
      if(mime!==undefined&&(typeof mime!=='string'||!/^[a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+$/.test(mime)))return response('INVALID_MIME',400);
      const source=await downloadFileSource(sourceUrl);const type=mime??source.mime;
      const stored=await fetch(`${supabaseUrl}/storage/v1/object/${bucket}/${grant.object_key}`,{method:'POST',headers:{...privilegedHeaders,'Content-Type':type,'x-upsert':'false'},body:source.body,redirect:'error'});
      if(!stored.ok)return response('IMPORT_FAILED',400);
      return Response.json({size:source.size,mime:type},{headers:{'Cache-Control':'no-store'}});
    }
    const objectUrl = `${supabaseUrl}/storage/v1/object/${bucket}/${grant.object_key}`;
    if (request.method === 'GET') {
      const stored = await fetch(objectUrl,{headers:privilegedHeaders,redirect:'error'});
      if (!stored.ok) return response('NOT_FOUND',404);
      return new Response(stored.body,{headers:{
        'Content-Type':grant.mime,'Content-Length':String(grant.size),
        'Content-Disposition':'attachment','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      }});
    }
    if (!request.body) return response('INVALID_BODY',400);
    if (request.headers.get('content-type') !== grant.mime) return response('INVALID_MIME',400);
    const length = request.headers.get('content-length');
    if (length !== null && Number(length) !== grant.size) return response('SIZE_MISMATCH',400);
    let received = 0;
    const bounded = request.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
      transform(chunk,controller) {
        received += chunk.byteLength;
        if (received > grant.size) throw new Error('SIZE_MISMATCH');
        controller.enqueue(chunk);
      },
      flush() { if (received !== grant.size) throw new Error('SIZE_MISMATCH'); },
    }));
    const uploaded = await fetch(objectUrl,{
      method:'POST', headers:{...privilegedHeaders,'Content-Type':grant.mime,'x-upsert':'false'},
      body:bounded, redirect:'error',
    });
    // Storage enforces immutable unique object keys; replay cannot overwrite.
    if (!uploaded.ok) return response('UPLOAD_FAILED',409);
    return Response.json({uploaded:true},{headers:{'Cache-Control':'no-store'}});
  } catch(error) {
    const allowed=['FILE_SOURCE_UNAVAILABLE','FILE_SIZE_LIMIT','FILE_SIZE_MISMATCH','INVALID_FILE_URL'];
    const code=error instanceof Error&&allowed.includes(error.message)?error.message:'TRANSFER_FAILED';
    return response(code,400);
  }
}
