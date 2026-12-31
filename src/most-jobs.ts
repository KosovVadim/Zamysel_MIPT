import {z} from 'zod';
import {sha, uuid} from './access.ts';
import {Fault, LIMITS, notFound} from './contract.ts';
import type {Graph} from './graph.ts';
import {draft, draftOperation} from './most-draft.ts';

const key=z.string().trim().min(1).max(100);
const call=z.strictObject({tool:z.string().min(1).max(50),args:z.record(z.string(),z.unknown())});
type Call=z.infer<typeof call>;
type Invoke=(project:string,userId:string,request:Call,trace:string)=>Promise<object>;
const envelope=z.strictObject({
  requestId:key,afterCursor:z.string().min(1).max(1000).optional(),
  draft:z.union([draft,z.array(draft).min(1).max(LIMITS.batch)]).optional(),
  call:call.optional()
}).refine(v=>!!v.draft!==!!v.call);

const input=z.strictObject({
  requestId:z.string().trim().min(1).max(100),
  draft:z.union([draft,z.array(draft).min(1).max(LIMITS.batch)])
});
const columns=`id as "jobId", request_id as "requestId",state, created_at as "createdAt",
  finished_at as "finishedAt",receipt`;
const live=`from most_devices d
  join memberships m on m.id=d.member_id and m.project_id=d.project_id
  join sessions s on s.token_hash=d.session_hash and s.user_id=m.user_id
  where d.pairing_id=$1 and d.automation and d.challenge_hash is null and d.activated_at is not null
    and m.removed_at is null and s.expires_at>clock_timestamp() and d.expires_at>clock_timestamp()`;

function compile(body:unknown,pairing:string) {
  const parsed=input.safeParse(body);
  if(!parsed.success) throw new Fault(422,'VALIDATION','Укажите requestId и от 1 до 50 задач или заметок.');
  const {requestId,draft:d}=parsed.data;
  const list=Array.isArray(d)?d:[d];
  const targets=new Set<string>();
  const ops=list.map((item,index)=>{
    if(item.id && targets.has(item.id)) throw new Fault(422,'VALIDATION','Объедините правки одной карточки.');
    if(item.id) targets.add(item.id);
    return draftOperation(item,sha(JSON.stringify(['job',pairing,requestId,index]))).op;
  });
  return {requestId,d,ops,hash:sha(JSON.stringify(d))};
}

// The HTTP adapter resolves the pairing from the credential, never from user arguments.
export function mostJobs(graph:Graph,invoke?:Invoke) {
  const db=graph.db;
  async function enqueue(pairing:string,body:unknown) {
    const parsed=envelope.safeParse(body);
    if(!parsed.success) throw new Fault(422,'VALIDATION','Укажите requestId и одно поле draft или call.');
    const {requestId,draft:d,call:request,afterCursor}=parsed.data;
    if(d) compile({requestId,draft:d},pairing);
    if(request && (!invoke || Object.hasOwn(request.args,'projectId')))
      throw new Fault(403,'PROJECT_SCOPE','Область действия задаёт подключение.');
    // Preserve the digest and representation of jobs created before envelopes.
    const payload=d && !afterCursor ? d : parsed.data;
    const hash=sha(JSON.stringify(payload));
    return db.transaction(async tx=>{
      const [device]=await tx.query('select d.pairing_id '+live+' for update of d',[pairing]);
      if(!device) throw new Fault(403,'PROJECT_SCOPE','Автономная запись недоступна.');
      const [prev]=await tx.query(`select ${columns},body_hash from most_jobs where pairing_id=$1 and request_id=$2`,[pairing,requestId]);
      if(prev) {
        const {body_hash,...job}=prev;
        if(body_hash!==hash) throw new Fault(409,'IDEMPOTENCY_MISMATCH','Для другого поручения нужен новый requestId.');
        return job;
      }
      const [full]=await tx.query("select 1 from most_jobs where pairing_id=$1 and state='queued' offset 49 limit 1",[pairing]);
      if(full) throw new Fault(429,'RATE_LIMITED','В очереди уже 50 поручений.');
      const [reserved]=await tx.query(`insert into most_batches(pairing_id,request_id,body_hash)
        values ($1,$2,$3) on conflict do nothing returning request_id`,[pairing,requestId,'queued:'+hash]);
      if(!reserved) throw new Fault(409,'IDEMPOTENCY_MISMATCH','Этот ключ уже использован для прямой записи.');
      const [job]=await tx.query(`insert into most_jobs(pairing_id,request_id,body_hash,payload)
        values ($1,$2,$3,$4::jsonb) returning ${columns}`,[pairing,requestId,hash,JSON.stringify(payload)]);
      return job;
    });
  }
  async function get(pairing:string,id:string) {
    const [job]=await db.query(`select ${columns} from most_jobs where pairing_id=$1 and id=$2`,[pairing,uuid(id)]);
    if(!job) throw notFound();
    return job;
  }
  async function cancel(pairing:string,id:string) {
    const [job]=await db.query(`update most_jobs set state='cancelled',payload=null,finished_at=now()
      where pairing_id=$1 and id=$2 and state='queued' returning ${columns}`,[pairing,uuid(id)]);
    if(job) return job;
    const existing=await get(pairing,id);
    if(existing.state==='cancelled') return existing;
    throw new Fault(409,'ALREADY_FINISHED','Поручение уже завершено. Проверьте квитанцию.');
  }
  // No durable "running" state. A crash rolls back both the writes and the receipt.
  async function run(job:Record<string,any>) {
    const {id,pairing_id:pairing,project_id:project,user_id:userId}=job;
    try {
      // Only a read may run outside the write transaction. Recheck access before publishing its result.
      const [currentJob]=await db.query(`select j.payload from most_jobs j where j.id=$1 and j.state='queued' and j.attempts=$2`,[id,job.attempts]);
      if(!currentJob) return;
      const wrapped=currentJob.payload?.requestId ? envelope.parse(currentJob.payload) : undefined;
      const ctx={userId,channel:'web' as const};
      if(wrapped) {
        const [active]=await db.query('select d.member_id '+live,[pairing]);
        if(!active) throw new Fault(403,'PROJECT_SCOPE','Доступ истёк.');
        if(wrapped.afterCursor) {
          const page=await graph.sync(ctx,project,wrapped.afterCursor,{},1);
          if(!page.changes.length) {
            await db.query("update most_jobs set ready_at=now()+interval '5 seconds' where id=$1 and state='queued' and attempts=$2",[id,job.attempts]);
            return;
          }
        }
        if(wrapped.call) {
          if(!invoke) throw new Fault(503,'UNAVAILABLE','Нет исполнителя инструментов.');
          const result=await invoke(project,userId,wrapped.call,id);
          const receipt=JSON.stringify({ok:true,result});
          if(Buffer.byteLength(receipt)>512*1024) throw new Fault(413,'TOO_LARGE','Уменьшите выборку.');
          await db.transaction(async tx=>{
            const [stillActive]=await tx.query('select d.member_id '+live+' for share of d,s,m',[pairing]);
            if(!stillActive) throw new Fault(403,'PROJECT_SCOPE','Доступ истёк.');
            await tx.query(`update most_jobs set state='done',finished_at=now(),payload=null,receipt=$2::jsonb
              where id=$1 and state='queued' and attempts=$3`,[id,receipt,job.attempts]);
          });
          return;
        }
      }
      await graph.atomic({userId,channel:'web'},project,async(once,tx,me)=>{
        const [grant]=await tx.query('select d.member_id '+live+' for share of d,s',[pairing]);
        if(!grant || grant.member_id!==me.memberId) throw new Fault(403,'PROJECT_SCOPE','Доступ истёк.');
        const [row]=await tx.query(`select request_id,payload from most_jobs
          where id=$1 and pairing_id=$2 and state='queued' and attempts=$3 for update`,[id,pairing,job.attempts]);
        if(!row) return;
        const {ops,d}=compile({requestId:row.request_id,draft:wrapped?.draft??row.payload},pairing);
        const items=Array.isArray(d)?d:[d];
        const results=[];
        for(const [index,op] of ops.entries()) {
          if(op.op==='patch') {
            const [current]=await tx.query('select type,version from objects where project_id=$1 and id=$2 and deleted_at is null',[project,op.objectId]);
            if(!current || current.type!==items[index].type) throw notFound();
            if(current.version!==op.baseVersion) throw new Fault(409,'VERSION_CONFLICT','Карточка изменилась. Перечитайте её.');
          }
          results.push(await once(op));
        }
        await tx.query(`update most_jobs set state='done',finished_at=now(),payload=null,receipt=$2::jsonb where id=$1`,
          [id,JSON.stringify({ok:true,results})]);
      });
    } catch(e) {
      // If another worker won, never overwrite its receipt or a cancellation.
      const transient=!(e instanceof Fault) || e.status>=500;
      const retry=transient && job.attempts<2;
      const error=e instanceof Fault?{code:e.code,message:e.message}:{code:'INTERNAL',message:'Ошибка исполнения.'};
      await db.query(`update most_jobs set attempts=attempts+1,ready_at=now()+interval '5 seconds',
        state=case when $3 then 'queued' else 'failed' end,
        payload=case when $3 then payload else null end,finished_at=case when $3 then null else now() end,
        receipt=case when $3 then null else $4::jsonb end
        where id=$1 and state='queued' and attempts=$2`,[id,job.attempts,retry,JSON.stringify({ok:false,error})]);
    }
  }
  async function drain() {
    // At most one head per connection per round. A stalled head blocks only its own queue.
    const heads=await db.query(`select j.id,j.pairing_id,j.attempts,d.project_id,m.user_id
      from most_jobs j join most_devices d on d.pairing_id=j.pairing_id join memberships m on m.id=d.member_id
      where j.state='queued' and j.ready_at<=now() and not exists
      (select 1 from most_jobs p where p.pairing_id=j.pairing_id and p.state='queued' and p.seq<j.seq)
      order by j.ready_at,j.seq limit 20`);
    for(const job of heads) await run(job);
    return heads.length;
  }
  function start() {
    let running:Promise<void>|undefined;
    const timer=setInterval(()=>{
      if(running) return;
      running=drain().then(()=>{}).catch(()=>console.error('MOST queue unavailable')).finally(()=>{running=undefined;});
    },1000);
    timer.unref();
    return async()=>{clearInterval(timer);await running;};
  }
  async function recent(pairing:string) {
    return db.query(`select id as "jobId", request_id as "requestId",state,created_at as "createdAt",
      finished_at as "finishedAt" from most_jobs where pairing_id=$1 order by seq desc limit 50`,[pairing]);
  }
  return {enqueue,get,recent,cancel,drain,start};
}
