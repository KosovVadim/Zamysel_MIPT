import {mostJobs} from '../src/most-jobs.ts';
// Experimental GET transport. Never mount on the application router or accept a database URL.
import { randomUUID } from 'node:crypto';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Sql } from '../src/db.ts';
import { Files } from '../src/files.ts';
import { serve } from '@hono/node-server';
import { Access, secret, sha, type Ctx } from '../src/access.ts';
import { Fault } from '../src/contract.ts';
import { openDatabase, migrate } from '../src/db.ts';
import { Graph } from '../src/graph.ts';
import { payload, draftOperation } from '../src/most-draft.ts';

const headers = {
  'Cache-Control':'private, no-store', 'Referrer-Policy':'no-referrer',
  'X-Robots-Tag':'noindex, nofollow, noarchive', 'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options':'nosniff'
};
const reply = (data:unknown,status=200) => Response.json(data,{headers,status});

export async function mostLab(origin:string, clock=Date.now) {
  const db = await openDatabase({});
  await migrate(db);
  const access = new Access(db,origin,secret()), graph = new Graph(db);
  const dir=await mkdtemp(join(tmpdir(),'most-lab-'));
  const files=new Files({db,graph,dir,origin,embedder:null});
  const person = async (login:string):Promise<Ctx> => ({
    userId:(await access.createUser({login,name:login,password:secret()})).id,channel:'web'
  });
  const owner=await person('owner'), agent=await person('participant');
  const {id}=await access.createProject(owner,{name:'МОСТ · Песочница',requestId:randomUUID()});
  const invitation=await access.invite(owner,id,randomUUID());
  const {memberId}=await access.acceptInvite(agent,new URL(invitation.url).hash.slice('#invite='.length));
  const session=await access.openSession(agent.userId);
  const path='/most/'+id+'/'+secret();
  const pairing=randomUUID(), jobs=mostJobs(graph);
  await db.query(`insert into most_devices(device_hash,project_id,member_id,session_hash,expires_at,activated_at,automation,pairing_id)
    values ($1,$2,$3,$4,now()+interval '15 minutes',now(),true,$5)`,[sha(path),id,memberId,sha(session),pairing]);
  const stopJobs=jobs.start();
  const expires=clock()+900_000;
  type Execution={queued?:Promise<Record<string,any>>;receipt?:Promise<unknown>};
  const executions=new Map<string,Execution>();
  type Ticket={draft?:unknown;key:string;apply:(guard:(tx:Sql)=>Promise<void>)=>Promise<unknown>;until:number};
  const tickets=new Map<string,Ticket>();
  let budget=100;
  async function status(jobId:string,accepted=false) {
    const job=await jobs.get(pairing,jobId);
    const next=job.state==='queued'?'job&jobId='+job.jobId:'read';
    return reply({...job,nextUrl:origin+path+'?action='+next+'&retry='+randomUUID()},accepted && job.state==='queued'?202:200);
  }
  async function handle(req:Request) {
    const u=new URL(req.url), q=u.searchParams;
    if(u.pathname!==path) return reply({error:'unknown'},404);
    if(req.method!=='GET' || /prefetch|prerender/i.test([req.headers.get('purpose'),req.headers.get('sec-purpose')].join(' ')))
      return new Response(null,{status:405,headers});
    if(clock()>=expires) return reply({error:'expired'},410);
    if(u.search.length>8192 || new Set(q.keys()).size!==q.size) return reply({error:'invalid query'},422);
    await access.sessionUser(session);
    const {role}=await graph.manifest(agent,id);
    const action=q.get('action');
    if(action==='job') return status(q.get('jobId')||'');
    if(action==='file') return reply(await files.read(agent,id,q.get('id')||''));
    if(!action || action==='read') {
      const {items}=await graph.list(agent,{projectId:id,mode:'list',limit:100});
      return reply({role,items,instructions:[
        'Изолированный тест. Только вымышленные данные. Открывай адреса напрямую, не публикуй их.',
        'К исходному пути добавь ?action=prepare&type=task&title=Тест или type=note. Кодируй значения URL.',
        'Можно добавить text, для задачи status=todo|doing|blocked|done, dueDate, result. Для правки добавь id и version, укажи только изменяемые поля.',
        'Пакет: action=prepare&batch=URL-кодированный массив объектов. Файл: action=prepare&type=file&name=Итог.md&text=Текст. Читать через action=file и id.',
        'Для очереди задач и заметок сверь change, открой ?action=enqueue&ticket=ЗНАЧЕНИЕ и следуй nextUrl, пока state=queued. Успех только при done. После done nextUrl перечитает проект.',
        'Только для файла или явного запроса прямой записи сверь change и открой тот же путь с ?action=commit&ticket=ЗНАЧЕНИЕ из ответа. Успех только при ok=true.'
      ]});
    }
    if(action==='prepare') {
      q.delete('action');
      let body:unknown=Object.fromEntries(q);
      if(q.size===1 && q.has('batch')) {
        try { body=JSON.parse(q.get('batch')!); } catch { return reply({error:'invalid JSON'},422); }
        if(!Array.isArray(body)) return reply({error:'invalid batch'},422);
      }
      const parsed=payload.safeParse(body);
      if(!parsed.success) return reply({error:'invalid fields'},422);
      if(budget<=0) return reply({error:'lab limit'},429);
      const d=parsed.data;
      let apply:Ticket['apply'];
      if(!Array.isArray(d) && d.type==='file') {
        const mime=/\.md$/i.test(d.name)?'text/markdown':'text/plain';
        apply=async guard=>({ok:true,...await files.upload(agent,id,{...d,mime,requestId:sha(JSON.stringify(d))},guard)});
      } else {
        const items=Array.isArray(d)?d:[d];
        const ops=items.map((item,i)=>draftOperation(item,Array.isArray(d)?sha(JSON.stringify([path,d,i])):path).op);
        for(const item of items) {
          if(!item.id) continue;
          const previous=await graph.get(agent,id,item.id);
          if(previous.type!==item.type || previous.version!==Number(item.version)) return reply({error:'stale or wrong type'},409);
        }
        apply=guard=>graph.atomic(agent,id,async once=>{
          const results=[];
          for(const op of ops) results.push(await once(op));
          return Array.isArray(d)?{ok:true,results}:results[0];
        },guard);
      }
      budget--;
      const ticket=secret(), until=Math.min(expires,clock()+60000);
      tickets.set(ticket,{apply,until,key:sha(JSON.stringify(d)),draft:Array.isArray(d)||d.type!=='file'?d:undefined});
      return reply({state:'prepared',change:d,ticket,until,
        next:'Сверь change с запросом. Для очереди задач и заметок добавь к исходному пути ?action=enqueue&ticket= и значение ticket. Затем открывай nextUrl до завершения. Успех только при done. Для файла используй commit.'});
    }
    if((action!=='commit' && action!=='enqueue')||q.size!==2) return reply({error:'invalid action'},422);
    const entry=tickets.get(q.get('ticket')??'');
    if(!entry || entry.until<=clock()) return reply({error:'unknown or expired ticket'},410);
    // Retries of prepare can yield different tickets for the same operation.
    const execution=executions.get(entry.key)??{};
    executions.set(entry.key,execution);
    if(action==='enqueue') {
      if(!entry.draft || execution.receipt) return reply({error:'not queueable'},409);
      execution.queued??=jobs.enqueue(pairing,{requestId:entry.key,draft:entry.draft});
      const job=await execution.queued.catch(error=>{
        if(executions.get(entry.key)===execution) executions.delete(entry.key);
        throw error;
      });
      return status(job.jobId,true);
    }
    if(execution.queued) return reply({error:'already queued'},409);
    // Share an in-flight commit across simultaneous previews and retries.
    execution.receipt??=entry.apply(async tx=>{
      const [active]=await tx.query(
        `select 1 from sessions s join memberships m on m.user_id=s.user_id
         where m.id=$1 and m.removed_at is null and s.token_hash=$2 and s.expires_at>now() for share`,[memberId,sha(session)]);
      if(!active || entry.until<=clock()) throw new Fault(403,'FORBIDDEN','Доступ истёк');
    });
    return reply(await execution.receipt.catch(error=>{
      if(executions.get(entry.key)===execution) executions.delete(entry.key);
      throw error;
    }));
  }
  return {
    url:origin+path, close:async()=>{await stopJobs();await files.stop();await db.close();await rm(dir,{recursive:true,force:true});}, revoke:()=>access.closeSession(session),
    remove:()=>access.removeMember(owner,id,memberId),
    fetch:async(req:Request)=>{
      try { return await handle(req); }
      catch(e){ return e instanceof Fault ? reply({error:e.code},e.status) : reply({error:'internal'},500); }
    }
  };
}

if(import.meta.main) {
  const port=Number(process.env.PORT||8787);
  const origin=new URL(process.env.LAB_ORIGIN||'http://127.0.0.1:'+port).origin;
  const lab=await mostLab(origin);
  const server=serve({hostname:'127.0.0.1',port,fetch:lab.fetch},()=>{
    console.log('Тестовая ссылка на 15 минут. Только вымышленные данные. Не публикуйте.');
    console.log(lab.url);
  });
  const stop=()=>server.close(()=>void lab.close());
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
  setTimeout(stop,900000).unref();
}
