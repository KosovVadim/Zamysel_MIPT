import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { iso, requireMember, sha, uuid, type Ctx } from './access.ts';
import { Fault, notFound, type runInput, type runParams, type runControl, type runDto, type Operation } from './contract.ts';
import type { Sql } from './db.ts';
import type { Graph, OpResult } from './graph.ts';

type Run = z.infer<typeof runDto>;
type Start = z.infer<typeof runInput>;
type Control = z.infer<typeof runControl>;
type Page = z.infer<typeof runParams>;
type Once = (op:Operation) => Promise<OpResult>;

function runStatus(tasks:Run['tasks']): Run['status'] {
  if (tasks.some(t => t.status==='blocked' || t.status==='deleted')) return 'blocked';
  if (tasks.every(t => t.status==='done')) return 'done';
  return tasks.some(t => t.status==='doing' || t.status==='done') ? 'doing' : 'todo';
}

// Одна выборка на страницу, включая статусы и короткие результаты из актуальных карточек.
async function readRuns(tx:Sql, project:string, query:Page, id?:string) {
  const limit = id ? 1 : query.limit ?? 20;
  const rows = await tx.query(`with page as (
    select r.*, o.title as source_title from project_runs r
    left join objects o on o.id=r.source_id and o.deleted_at is null
    where r.project_id=$1 and ($2::uuid is null or r.id=$2) and ($3::uuid is null or r.source_id=$3)
      and ($4::uuid is null or (r.created_at,r.id)<(select created_at,id from project_runs where project_id=$1 and id=$4))
    order by r.created_at desc,r.id desc limit $5
  )
  select p.*, s.task_id, s.synthesis, s.waiting, s.automatic, s.attempts, t.version,
    t.deleted_at, t.title as task_title, t.fields->>'status' as status,
    left(t.fields->>'description',400) as description, left(t.fields->>'result',600) as result,
    n.id as node_id, n.title as node_title
  from page p join run_steps s on s.run_id=p.id join objects t on s.task_id=t.id
    left join edges e on e.from_id=t.id and e.relation='routed_to'
    left join objects n on n.id=e.to_id and n.deleted_at is null
  order by p.created_at desc,p.id desc,s.position`,
    [project,id ?? null,query.sourceId ?? null,query.cursor ?? null,limit+1]);
  const runs = new Map<string,Run>();
  for (const r of rows) {
    if (!runs.has(r.id)) runs.set(r.id,{id:r.id,title:r.title,brief:r.brief,createdAt:iso(r.created_at),
      sourceId:r.source_id,sourceTitle:r.source_title,status:r.cancelled_at ? 'cancelled' : 'todo',tasks:[]});
    const status = r.deleted_at ? 'deleted' : r.cancelled_at && r.status!=='done' ? 'cancelled' : r.waiting ? 'waiting' : r.status;
    runs.get(r.id)!.tasks.push({id:r.task_id,title:r.deleted_at ? 'Удалённое поручение' : r.task_title,
      description:r.deleted_at ? '' : r.description ?? '',result:r.deleted_at ? null : r.result,
      nodeId:r.node_id,nodeTitle:r.node_title,version:r.version,status,
      automatic:r.automatic,attempts:r.attempts,synthesis:r.synthesis});
  }
  const items = [...runs.values()].slice(0,limit);
  for (const run of items) if (run.status!=='cancelled') run.status = runStatus(run.tasks);
  return {items,nextCursor:runs.size>limit ? items.at(-1)!.id : null};
}
async function readRun(tx:Sql, project:string, id:string) {
  const [run] = (await readRuns(tx,project,{},uuid(id))).items;
  if (!run) throw notFound('Совместная работа не найдена.');
  return run;
}
async function routeStep(once:Once, objectId:string, baseVersion:number, nodeId:string) {
  try {
    await once({op:'dispatch',requestId:randomUUID(),objectId,baseVersion,nodeId});
  } catch (e) {
    // Только автоматическое назначение может ждать подключения подходящей ноды.
    if (!(nodeId==='auto' && e instanceof Fault && e.code==='NO_NODE')) throw e;
  }
}

export function projectRuns(graph:Graph) {
  const db = graph.db;
  async function list(ctx:Ctx, project:string, q:Page) {
    await requireMember(db,ctx,project);
    return readRuns(db,project,q);
  }
  async function get(ctx:Ctx, project:string, id:string) {
    await requireMember(db,ctx,project);
    return readRun(db,project,id);
  }
  // Никаких запросов к моделям внутри транзакции. Повтор возвращает тот же запуск с текущими версиями.
  function change(ctx:Ctx, project:string, input:Start|Control, target?:string) {
    return graph.atomic(ctx,project,async (once,tx,me) => {
      const key = [me.memberId,project,input.requestId];
      const hash = sha(JSON.stringify(['project-run',target,input]));
      const [prev] = await tx.query('select body_hash,result from requests where member_id=$1 and project_id=$2 and request_id=$3',key);
      if (prev) {
        if (hash!==prev.body_hash) throw new Fault(409,'IDEMPOTENCY_MISMATCH','Для другого запуска нужен новый requestId.');
        return readRun(tx,project,prev.result.runId);
      }
      const id = target ? uuid(target) : randomUUID();
      if ('tasks' in input) {
        const source = input.sourceId ?? (await once({op:'create',requestId:randomUUID(),object:{
          type:'note',title:input.title,fields:{body:input.brief ?? ''},
        }})).objectId;
        if (!(await tx.query('select 1 from objects where project_id=$1 and id=$2 and deleted_at is null',[project,source])).length)
          throw notFound('Материал недоступен в этом проекте.');
        await tx.query(`insert into project_runs(id,project_id,source_id,title,brief,created_by) values ($1,$2,$3,$4,$5,$6)`,
          [id,project,source,input.title,input.brief ?? '',me.memberId]);
        const tasks = input.synthesis ? [...input.tasks,input.synthesis] : input.tasks;
        const shared = [...new Set([source,...input.materialIds ?? []])].map(toId=>({relation:'about',toId}));
        const results:typeof shared = [];
        for (const [position,task] of tasks.entries()) {
          const synthesis = position===input.tasks.length;
          const description = [task.description,synthesis && 'Сведи результаты всех поручений в единый ответ. Отдели факты от гипотез. Предложи следующие шаги.',
            'Общая цель — '+input.title, input.brief].filter(Boolean).join('\n\n');
          const created = await once({op:'create',requestId:randomUUID(),object:{type:'task',title:task.title,
            fields:{description},links:synthesis ? [...shared,...results] : shared}});
          await tx.query('insert into run_tasks(run_id,task_id,position,synthesis,automatic) values ($1,$2,$3,$4,$5)',
            [id,created.objectId,position,synthesis,task.nodeId==='auto']);
          await routeStep(once,created.objectId,created.version,task.nodeId);
          if (!synthesis) results.push({relation:'about',toId:created.objectId});
        }
      } else {
        const run = await readRun(tx,project,id);
        if (run.status==='cancelled' || run.status==='done')
          throw new Fault(409,'TASK_STATE','Запуск уже завершён.');
        if (input.action==='cancel' && input.taskId)
          throw new Fault(422,'VALIDATION','Отмена относится ко всему запуску.');
        const retry = input.action==='retry';
        const selected = run.tasks.filter(t => retry ? t.status==='blocked' && (!input.taskId || t.id===input.taskId)
          : t.status!=='done' && t.status!=='deleted');
        if (retry && !selected.length) throw new Fault(409,'TASK_STATE','Нет заблокированных задач для повтора.');
        for (const task of selected) {
          const updated = await once({op:'patch',requestId:randomUUID(),objectId:task.id,baseVersion:task.version,
            patch:{fields:retry ? {status:'todo',result:null} : {status:'blocked',...(!task.result && {result:'Совместная работа остановлена.'})}}});
          if (retry) {
            await tx.query('update run_tasks set recoveries=0 where task_id=$1',[task.id]);
            if (task.automatic) await routeStep(once,task.id,updated.version,'auto');
          } else if (task.nodeId) {
            await once({op:'dispatch',requestId:randomUUID(),objectId:task.id,baseVersion:updated.version,nodeId:null});
          }
        }
        if (!retry) await tx.query('update project_runs set cancelled_at=clock_timestamp() where id=$1',[id]);
      }
      await tx.query('insert into requests(member_id,project_id,request_id,body_hash,result) values ($1,$2,$3,$4,$5::jsonb)',
        [...key,hash,JSON.stringify({runId:id})]);
      return readRun(tx,project,id);
    });
  }

  // Все проверки повторяются под блокировкой проекта. Параллельные сигналы не могут
  // вернуть один захват в очередь дважды или отобрать ручное назначение.
  async function reconcile(ctx:Ctx, project:string, idleNode?:string) {
    await graph.atomic({...ctx,channel:'system'},project,async (once,tx) => {
      const expired = await tx.query(`select s.*,t.version from run_steps s join objects t on t.id=s.task_id
        join memberships m on m.id=s.claimed_by
        where s.project_id=$1 and s.cancelled_at is null and t.deleted_at is null and t.fields->>'status'='doing'
          and (s.lease_until<=clock_timestamp() or m.removed_at is not null)`,[project]);
      for (const t of expired) {
        const retry = t.automatic && t.lease_until && t.recoveries<2;
        const updated = await once({op:'patch',requestId:randomUUID(),objectId:t.task_id,baseVersion:t.version,
          patch:{fields:retry ? {status:'todo'} : {status:'blocked',result:'Связь с исполнителем потеряна. Проверьте результат перед повтором.'}}});
        if (retry) {
          await tx.query('update run_tasks set recoveries=recoveries+1 where task_id=$1',[t.task_id]);
          await routeStep(once,t.task_id,updated.version,'auto');
        }
      }
      if (!idleNode) return;
      const candidates = await tx.query(`select t.id,t.version from run_steps s join objects t on t.id=s.task_id
        left join edges e on e.from_id=t.id and e.relation='routed_to'
        left join objects n on n.id=e.to_id
        where s.project_id=$1 and s.automatic and not s.waiting and s.cancelled_at is null
          and t.deleted_at is null and t.fields->>'status'='todo' and e.to_id is distinct from $2::uuid
          and (e.to_id is null or n.fields->>'state'<>'active' or not exists (
            select 1 from node_connections c join memberships m on m.id=c.member_id
            where c.node_id=n.id and m.removed_at is null and c.state in ('busy','idle') and c.seen_at>now()-interval '90 seconds'
          ) or exists (
            select 1 from edges b join objects other on other.id=b.from_id
            where b.to_id=n.id and b.relation='routed_to' and other.deleted_at is null and other.id<>t.id
              and other.fields->>'status' in ('doing','todo')
              and not exists(select 1 from run_steps w where w.task_id=other.id and (w.waiting or w.cancelled_at is not null))
          ))
        order by t.created_at,s.position limit 50`,[project,idleNode]);
      for (const t of candidates) await routeStep(once,t.id,t.version,'auto');
    });
  }
  async function drain() {
    const projects = await db.query(`select distinct r.project_id,owner.user_id from run_tasks s
      join project_runs r on s.run_id=r.id
      join memberships m on m.id=s.claimed_by
      join memberships owner on owner.project_id=r.project_id and owner.role='owner' and owner.removed_at is null
      where r.cancelled_at is null and (s.lease_until<=now() or m.removed_at is not null)`);
    for (const row of projects) await reconcile({userId:row.user_id,channel:'system'},row.project_id);
  }
  return {list,get,drain,reconcile,
    start:(ctx:Ctx,project:string,input:Start)=>change(ctx,project,input),
    control:(ctx:Ctx,project:string,id:string,input:Control)=>change(ctx,project,input,id)};
}
