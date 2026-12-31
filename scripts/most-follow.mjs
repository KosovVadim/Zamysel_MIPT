// Usage: MOST_LINK=... MOST_STATE=... node scripts/most-follow.mjs [local-handler.mjs]
import { setTimeout as sleep } from 'node:timers/promises';
import { readFile,writeFile,rename,mkdir } from 'node:fs/promises';
import { dirname,resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash,randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { watchMost } from '../public/most-watch.js';

export function mostClient(link,request=fetch) {
  const url=new URL(link), nonce=url.searchParams.get('project');
  if(!/^\/most\/[a-f0-9-]{36}$/.test(url.pathname)||!nonce||!/^[\w-]{43}$/.test(nonce)||
    url.username||url.password||!(url.protocol==='https:'||url.protocol==='http:'&&['127.0.0.1','localhost'].includes(url.hostname)))
    throw Error('Нужна HTTPS-ссылка проекта из подключения.');
  const path=url.origin+url.pathname, auth={'Most-Project':nonce};
  async function send(action,{cursor,body,signal}={}) {
    const headers={...auth,Accept:'application/json'};
    if(cursor) headers['Most-Cursor']=cursor;
    if(body) headers['Content-Type']='application/json';
    const response=await request(path+'?action='+action,{redirect:'error',headers,method:body?'POST':'GET',
      body:body?JSON.stringify(body):undefined,signal:signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000)});
    const data=await response.json().catch(error=>{throw Object.assign(error,{status:response.status});});
    if(!response.ok) throw Object.assign(Error(data.error?.code||'MOST'),{status:response.status});
    return data;
  }
  return {
    key:createHash('sha256').update(path+':'+nonce).digest('hex'),
    send,
    enqueue:(draft,requestId,afterCursor)=>send('enqueue',{body:{draft,requestId,afterCursor}}),
    delegate:(tool,args,requestId,afterCursor)=>send('enqueue',{body:{requestId,call:{tool,args},afterCursor}}),
    jobs:()=>send('jobs'),
    job:jobId=>send('job&jobId='+encodeURIComponent(jobId)),
    cancel:jobId=>send('cancel',{body:{jobId}}),
    save:(draft,requestId)=>send('save',{body:{draft,requestId}}),
    async upload(name,mime,bytes,requestId) {
      if(!requestId) throw Error('Укажите requestId');
      const response=await request(path+'?action=upload',{method:'POST',redirect:'error',headers:{
        ...auth,'Content-Type':mime,'Most-Filename':encodeURIComponent(name),'Idempotency-Key':requestId
      },body:bytes,signal:AbortSignal.timeout(60000)});
      if(!response.ok) throw Object.assign(Error('MOST upload'),{status:response.status});
      return response.json();
    },
    async download(id) {
      const response=await request(path+'?action=download&id='+encodeURIComponent(id),{
        redirect:'error',headers:auth,signal:AbortSignal.timeout(60000)});
      if(!response.ok) throw Object.assign(Error('MOST download'),{status:response.status});
      return new Uint8Array(await response.arrayBuffer());
    },
    async follow({cursor,onChange,checkpoint,signal,stream=true}) {
      // Capture the baseline before the initial snapshot so concurrent writes are replayed.
      // Retry only transport failures of reads. Never replay a handler or checkpoint here.
      async function read(action) {
        for(let attempt=0;;attempt++) {
          try { return await send(action,{cursor,signal}); }
          catch(error) {
            const transient=error.status===429 || error.status>=500 || error.name==='TimeoutError' || error instanceof TypeError;
            if(!transient || signal?.aborted || attempt>=3) throw error;
            await sleep(500*2**attempt,undefined,{signal});
          }
        }
      }
      async function drain() {
        for(;;) {
          const page=await read('changes');
          if(!cursor||page.reset) {
            const context=await read('context');
            await onChange({kind:'reset',project:context.project,context:context.result,cursor:page.cursor});
          } else if(page.events.length) {
            await onChange({kind:'changes',events:page.events,cursor:page.cursor});
          }
          await checkpoint(page.cursor);
          cursor=page.cursor;
          if(!page.hasMore) break;
        }
      }
      await drain();
      if(signal?.aborted) return;
      let error;
      const watcher=watchMost(path,()=>cursor,async()=>{
        try { await drain(); } catch(e) { error=e;watcher.close(); }
      },status=>{error=Error('MOST '+status);},{headers:auth,fetch:request,stream});
      signal?.addEventListener('abort',watcher.close,{once:true});
      try { await watcher.done; } finally { signal?.removeEventListener('abort',watcher.close); }
      if(error) throw error;
    }
  };
}

async function start() {
  const client=mostClient(process.env.MOST_LINK);
  delete process.env.MOST_LINK;
  const file=resolve(process.env.MOST_STATE||'.most/'+client.key+'.json');
  await mkdir(dirname(file),{recursive:true,mode:0o700});
  let cursor;
  try {
    const state=JSON.parse(await readFile(file,'utf8'));
    if(state.key===client.key) cursor=state.cursor;
  } catch(e) { if(e.code!=='ENOENT') throw e; }
  const handler=process.argv[2] ? (await import(pathToFileURL(resolve(process.argv[2])).href)).default :
    async data=>{
      if(!process.stdout.write(JSON.stringify(data)+'\n')) await once(process.stdout,'drain');
    };
  await client.follow({cursor,onChange:data=>handler(data,client),checkpoint:async cursor=>{
    const temp=file+'.'+randomUUID();
    await writeFile(temp,JSON.stringify({key:client.key,cursor}),{mode:0o600,flag:'wx'});
    await rename(temp,file);
  }});
}
if(import.meta.main) start().catch(e=>{console.error('МОСТ остановлен. Проверьте подключение и обработчик.',e.status||'');process.exitCode=1;});
