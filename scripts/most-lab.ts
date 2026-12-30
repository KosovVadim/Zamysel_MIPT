// Experimental GET transport. Never mount on the application router or accept a database URL.
import { randomUUID } from 'node:crypto';
import { serve } from '@hono/node-server';
import { Access, secret, sha, type Ctx } from '../src/access.ts';
import { Fault, type Operation } from '../src/contract.ts';
import { openDatabase, migrate } from '../src/db.ts';
import { Graph } from '../src/graph.ts';
import { draft, draftOperation } from '../src/most-draft.ts';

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
  const person = async (login:string):Promise<Ctx> => ({
    userId:(await access.createUser({login,name:login,password:secret()})).id,channel:'web'
  });
  const owner=await person('owner'), agent=await person('participant');
  const {id}=await access.createProject(owner,{name:'МОСТ · Песочница',requestId:randomUUID()});
  const invitation=await access.invite(owner,id,randomUUID());
  const {memberId}=await access.acceptInvite(agent,new URL(invitation.url).hash.slice('#invite='.length));
  const session=await access.openSession(agent.userId);
  const path='/most/'+id+'/'+secret();
  const expires=clock()+900_000;
  const tickets=new Map<string,{op:Operation; until:number; receipt?:unknown}>();
  let budget=100;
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
    if(!action || action==='read') {
      const {items}=await graph.list(agent,{projectId:id,mode:'list',limit:100});
      return reply({role,items,instructions:[
        'Изолированный тест. Только вымышленные данные. Открывай адреса напрямую, не публикуй их.',
        'К исходному пути добавь ?action=prepare&type=task&title=Тест или type=note. Кодируй значения URL.',
        'Можно добавить text, для задачи status=todo|doing|blocked|done, dueDate, result. Для правки добавь id и version, укажи только изменяемые поля.',
        'Сверь change с просьбой пользователя. Если всё совпадает, открой тот же путь с ?action=commit&ticket=ЗНАЧЕНИЕ из ответа. Успех только при ok=true.'
      ]});
    }
    if(action==='prepare') {
      q.delete('action');
      const parsed=draft.safeParse(Object.fromEntries(q));
      if(!parsed.success) return reply({error:'invalid fields'},422);
      const d=parsed.data;
      const {change,op}=draftOperation(d,path);
      if(d.id) {
        const item=await graph.get(agent,id,d.id);
        if(item.type!==d.type || item.version!==Number(d.version)) return reply({error:'stale or wrong type'},409);
      }
      if(budget<=0) return reply({error:'lab limit'},429);
      budget--;
      const ticket=secret(), until=Math.min(expires,clock()+60000);
      tickets.set(ticket,{op,until});
      // Return no navigable commit link. This deters simple crawlers, not arbitrary clients.
      return reply({state:'prepared',type:d.type,id:d.id,version:d.version,change,ticket,until,
        next:'Сверь правку. Для записи подставь ticket в инструкцию из обзора.'});
    }
    if(action!=='commit'||q.size!==2) return reply({error:'invalid action'},422);
    const entry=tickets.get(q.get('ticket')??'');
    if(!entry || entry.until<=clock()) return reply({error:'unknown or expired ticket'},410);
    if(entry.receipt) return reply(entry.receipt);
    // Graph checks live membership under the project lock and deduplicates concurrent retries.
    const {results:[result]}=await graph.mutate(agent,id,[entry.op],randomUUID(),async(tx,me)=>{
      const [active]=await tx.query('select 1 from sessions where user_id=$1 and token_hash=$2 and expires_at>now() for share',[agent.userId,sha(session)]);
      if(!active || me.memberId!==memberId || entry.until<=clock()) throw new Fault(403,'FORBIDDEN','Доступ истёк');
    });
    if(!result.ok) return reply(result,result.status);
    entry.receipt=result;
    return reply(result);
  }
  return {
    url:origin+path, close:()=>db.close(), revoke:()=>access.closeSession(session),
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
  serve({hostname:'127.0.0.1',port,fetch:lab.fetch},()=>{
    console.log('Тестовая ссылка на 15 минут. Только вымышленные данные. Не публикуйте.');
    console.log(lab.url);
  });
}
