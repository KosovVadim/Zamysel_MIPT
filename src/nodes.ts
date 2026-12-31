// Нода — профиль в графе проекта. Любые чтения выполняются от имени участника.
import { iso, requireMember, uuid, write, type Ctx } from './access.ts';
import { Fault, LIMITS, notFound, type heartbeatInput } from './contract.ts';
import type { z } from 'zod';
import type { Database, Sql } from './db.ts';
import { card, type Row } from './card.ts';

type Page = { cursor?: string; limit?: number };
type Queue = Page & { nodeId?: string; status?: string };
type Assignment = { relation: string; toId: string };
const after = (cursor?: string) => cursor ? uuid(cursor) : null;
function page<T extends { id: string }>(rows: T[], limit: number) {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items.at(-1)!.id : null };
}

const loadSql = `select e.to_id, count(*) filter (where t.fields->>'status' != 'doing')::int as pending,
    count(*) filter (where t.fields->>'status' = 'doing')::int as running
  from edges e join objects t on t.id=e.from_id and t.project_id=e.project_id
  where e.project_id=$1 and e.relation='routed_to' and t.deleted_at is null and t.fields->>'status' <> 'done'
    and not exists (select 1 from run_steps s where s.task_id=t.id and (s.waiting or s.cancelled_at is not null))
  group by e.to_id`;

type Signal = z.infer<typeof heartbeatInput>;
type ConnectionRow = Signal & { member_id: string; seen_at: Date; online: boolean };
// Отозванное членство сразу исключает сигнал. Текущий процесс важнее завершившегося.
const connectionSql = `left join lateral (
    select c.kind, c.state, c.seen_at, c.member_id,
      c.state <> 'stopped' and c.seen_at > now() - interval '90 seconds' as online
    from node_connections c join memberships m on m.id=c.member_id
    where c.node_id=n.id and m.project_id=n.project_id and m.removed_at is null
    order by online desc, c.seen_at desc limit 1
  ) signal on true`;
const connection = (c: ConnectionRow) => c.seen_at ? {
  memberId: c.member_id, kind: c.kind, state: c.state, seenAt: iso(c.seen_at), online: c.online,
} : null;

export async function nodeStatus(db: Database, ctx: Ctx, projectId: string, nodeId: string) {
  await requireMember(db, ctx, projectId);
  const [node] = await db.query<ConnectionRow & {active: boolean}>(`
    select n.fields->>'state'='active' as active, signal.* from objects n ${connectionSql}
    where n.project_id=$1 and n.id=$2 and n.type='node' and n.deleted_at is null`, [projectId, uuid(nodeId)]);
  if (!node) throw notFound();
  return { active: node.active, connection: connection(node) };
}

export function heartbeat(db: Database, ctx: Ctx, projectId: string, nodeId: string, signal: Signal) {
  return write(db, ctx, projectId, async (tx, member) => {
    const [node] = await tx.query<{active: boolean}>(`
      select fields->>'state'='active' as active from objects
      where project_id=$1 and id=$2 and type='node' and deleted_at is null`, [projectId, uuid(nodeId)]);
    if (!node) throw notFound();
    await tx.query(`insert into node_connections(node_id, member_id, kind, state) values ($1,$2,$3,$4)
      on conflict (node_id, member_id, kind) do update set state=excluded.state, seen_at=clock_timestamp()`,
    [nodeId, member.memberId, signal.kind, signal.state]);
    // Сигнал другого процесса на той же ноде не продлевает захват. Просроченный захват не оживляем.
    if (signal.state === 'busy' && signal.kind === 'worker' && signal.claim) {
      await tx.query(`update run_tasks s set lease_until=clock_timestamp()+interval '90 seconds'
        from edges e join objects t on t.id=e.from_id
        where s.task_id=$1 and s.claim_version=$2 and s.claimed_by=$3 and s.lease_until>clock_timestamp()
          and e.from_id=s.task_id and e.to_id=$4 and e.project_id=$5 and e.relation='routed_to'
          and t.deleted_at is null and t.version=s.claim_version and t.fields->>'status'='doing'`,
        [signal.claim.taskId, signal.claim.version, member.memberId, nodeId, projectId]);
    }
    return { active: node.active };
  });
}

export async function nodeList(db: Database, ctx: Ctx, projectId: string, q: Page) {
  await requireMember(db, ctx, projectId);
  const limit = q.limit ?? LIMITS.list;
  const rows = await db.query<Row & ConnectionRow & {pending: number; running: number; materials: number}>(`
    select n.*, signal.*, coalesce(l.pending,0) as pending, coalesce(l.running,0) as running,
      (select count(*)::int from edges e join objects c on c.id=e.to_id and c.deleted_at is null
        where e.from_id=n.id and e.relation='context') as materials
    from objects n left join (${loadSql}) l on l.to_id=n.id
    ${connectionSql}
    where n.project_id=$1 and n.type='node' and n.deleted_at is null and ($2::uuid is null or n.id>$2)
    order by n.id limit $3`, [projectId, after(q.cursor), limit+1]);
  return page(rows.map(n => ({ ...card(n), pending: n.pending, running: n.running, materials: n.materials, connection: connection(n) })), limit);
}

export async function queue(db: Database, ctx: Ctx, projectId: string, q: Queue) {
  await requireMember(db, ctx, projectId);
  const limit = q.limit ?? LIMITS.list;
  const rows = await db.query<Row & {node_id: string | null; node_title: string | null}>(`
    select t.*, n.id as node_id, n.title as node_title from objects t
    left join edges e on e.from_id=t.id and e.relation='routed_to'
    left join objects n on n.id=e.to_id and n.project_id=t.project_id and n.deleted_at is null
    where t.project_id=$1 and t.type='task' and t.deleted_at is null and ($2::uuid is null or
      (t.created_at,t.id)>((select created_at from objects where project_id=$1 and id=$2),$2))
      and not exists (select 1 from run_steps s where s.task_id=t.id and (s.waiting or s.cancelled_at is not null))
      and ($3::text is null or ($3='none' and n.id is null) or n.id::text=$3)
      and ($4::text is null or ($4='open' and t.fields->>'status'<>'done') or t.fields->>'status'=$4)
    order by t.created_at, t.id limit $5`, [projectId, after(q.cursor), q.nodeId ?? null, q.status ?? null, limit+1]);
  return page(rows.map(t => ({ ...card(t), nodeId: t.node_id, nodeTitle: t.node_title })), limit);
}

type Material = Row & { priority: number; file_status: string | null; excerpt: string | null; total: number; required_results: number };
const contextCard = (o: Material) => ({ ...card(o), scope: ['', 'shared', 'node', 'task', 'task'][o.priority],
  fileStatus: o.file_status, excerpt: o.excerpt });
const length = (value: unknown) => JSON.stringify(value).length;

/** Формируем один пакет для локальной модели. Бюджет относится к сериализованному JSON,
 * включая escape-последовательности. В обычной постраничной выдаче поля остаются короткими. */
function boundedContext(node: Row, task: Row | undefined, rows: Material[], budget: number) {
  const coverage = { budget, omitted: rows[0]?.total ?? 0, shortened: [] as string[],
    ...(rows[0]?.required_results && {requiredResults:rows[0].required_results}) };
  const packet = {
    node: { ...card(node), fields: {} as Row['fields'] },
    task: task ? { ...card(task), fields: {} as Row['fields'] } : null,
    items: [] as ReturnType<typeof contextCard>[], nextCursor: null, coverage,
  };
  // Зарезервированы 40 символов для ID в shortened и разделителя.
  function fill(row: Row, fields: Row['fields'], room: number, priority: string[]) {
    let shortened = false;
    for (const key of new Set([...priority, ...Object.keys(row.fields)])) {
      if (!Object.hasOwn(row.fields, key)) continue;
      const value = row.fields[key], cost = length(key) + 2;
      if (cost + length(value) <= room) {
        fields[key] = value;
      } else {
        shortened = true;
        if (typeof value !== 'string' || room - cost < 8) continue;
        let lo = 0, hi = Math.min(value.length, room - cost);
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (length(value.slice(0, mid)) + 1 <= room - cost) lo = mid;
          else hi = mid - 1;
        }
        fields[key] = value.slice(0, lo).toWellFormed() + '…';
      }
      room -= cost + length(fields[key]);
    }
    if (shortened) coverage.shortened.push(row.id);
  }
  const room = () => budget - length(packet) - 40;
  // Если задача и профиль целиком помещаются, оставляем их без сокращений.
  if (task && packet.task) {
    const available = room();
    const reserve = Math.min(Math.floor(available * .35), length(node.fields) + (rows.length ? 1200 : 0));
    fill(task, packet.task.fields, available - reserve, ['status', 'description', 'dueDate']);
  }
  const availableProfile = room();
  const reserve = rows.length ? Math.min(Math.floor(availableProfile * .35), rows.length * 1200) : 0;
  fill(node, packet.node.fields, availableProfile - reserve, ['state', 'instructions', 'memory', 'purpose']);
  let remaining = room();
  for (const [index, o] of rows.entries()) {
    const item = { ...contextCard(o), fields: {} as Row['fields'] };
    const available = remaining - length(item) - 1;
    if (available < 64) break;
    // Оставляем место и для соседних источников, если первый документ очень большой.
    const share = o.priority===4 ? available : Math.max(1000, Math.floor(available / Math.min(4, rows.length - index)));
    const before = coverage.shortened.length;
    fill(o.priority===4 ? {...o,fields:{result:o.fields.result ?? ''}} : o, item.fields, Math.min(share, available), ['result', 'body', 'description', 'summary']);
    remaining -= length(item) + 1 + (coverage.shortened.length > before ? 40 : 0);
    packet.items.push(item);
    coverage.omitted--;
  }
  return packet;
}

// Без обхода произвольной глубины. Объект, прикреплённый в нескольких местах, возвращается один раз.
// ID и версия указывают на полный оригинал, большие поля и текст файла в выдаче ограничены.
export async function nodeContext(db: Database, ctx: Ctx, projectId: string, nodeId: string, q: Page & {taskId?: string; budget?: number}) {
  if (q.budget && q.cursor !== undefined) throw new Fault(422, 'VALIDATION', 'Пакет с лимитом символов нельзя листать курсором.');
  const limit = q.limit ?? (q.budget ? LIMITS.maxPage : LIMITS.list);
  return db.transaction(async tx => {
    await requireMember(tx, ctx, projectId);
    const [node] = await tx.query<Row>(`select * from objects where project_id=$1 and id=$2 and type='node' and deleted_at is null`, [projectId, uuid(nodeId)]);
    if (!node) throw notFound();
    const [task] = q.taskId ? await tx.query<Row>(`select t.* from objects t join edges e on e.from_id=t.id and e.relation='routed_to'
      where t.project_id=$1 and t.id=$2 and t.type='task' and t.deleted_at is null and e.to_id=$3`, [projectId, uuid(q.taskId), node.id]) : [];
    if (q.taskId && !task) throw notFound('Задача не назначена этой ноде.');
    const rows = await tx.query<Material>(`
      with shared as (select id from objects where project_id=$1 and type='shared_context' and deleted_at is null),
      refs as (
        select id, 1 as priority from shared
        union all select e.to_id, 1 from edges e join shared s on s.id=e.from_id where e.relation='context'
        union all select to_id, 2 from edges where from_id=$2 and relation='context'
        union all select to_id, 3 from edges where from_id=$3 and relation='about'
        union all select d.task_id, 4 from run_tasks s join run_tasks d on d.run_id=s.run_id
          where s.task_id=$3 and s.synthesis and not d.synthesis
      )
      select o.*, r.priority, count(*) over()::int as total, count(*) filter (where r.priority=4) over()::int as required_results,
        a.status as file_status, left(a.pages->>0, 1200) as excerpt
      from (select id, max(priority) as priority from refs group by id) r
      join objects o on o.id=r.id left join attachments a on a.object_id=o.id
      where o.project_id=$1 and o.deleted_at is null and o.id<>$2 and o.id is distinct from $3::uuid
        and ($4::uuid is null or o.id>$4)
      order by case when $6 then r.priority end desc, case when $6 then o.updated_at end desc, o.id limit $5`,
    [projectId, node.id, task?.id ?? null, after(q.cursor), q.budget ? limit : limit+1, !!q.budget]);
    if (q.budget) return boundedContext(node, task, rows, q.budget);
    const items = rows.map(contextCard);
    return { node: { ...card(node), fields: node.fields }, task: task ? { ...card(task), fields: task.fields } : null, ...page(items, limit) };
  });
}

// Правило из панели Jira AI Engineer: точные фразы с границами слов, включая Node.js и C++.
export function matchesKeyword(word: string, text: string) {
  const literal = word.trim().toLowerCase().replace(/\s+/g,' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return literal && new RegExp(`(?:^|[^\\p{L}\\p{N}])${literal}(?![\\p{L}\\p{N}])`, 'u').test(text);
}

export async function dispatch(tx: Sql, task: Row, links: Assignment[], target: string | null,
  bot?: { nodeId: string; required: boolean }) {
  const keep = links.filter(l => l.relation !== 'routed_to');
  if (target === null) return { links: keep, reason: 'Назначение снято' };
  // Сравниваем очереди без самого поручения. При равной нагрузке оставляем его на месте.
  const current = links.find(l => l.relation === 'routed_to')?.toId ?? null;
  const nodes = await tx.query<{ id: string; keywords: string[] | null; available: boolean }>(`
    select n.id, n.fields->'keywords' as keywords, coalesce(signal.online and signal.state<>'error', false) as available
    from objects n left join (${loadSql}) l on l.to_id=n.id ${connectionSql}
    where n.project_id=$1 and n.deleted_at is null and n.type='node' and n.fields->>'state'='active'
      and ($2::uuid is null or n.id=$2)
    order by available desc, coalesce(signal.state='busy',false),
      coalesce(l.pending+l.running,0) - case when n.id=$3::uuid then 1 else 0 end,
      (n.id=$3::uuid) desc, n.created_at, n.id`,
    [task.project_id, target === 'auto' ? null : uuid(target), current]);
  const text = [task.title, task.fields.description].join(' ').toLowerCase().replace(/\s+/g, ' ');
  let best: { id: string; score: number; reason: string; available?: boolean } | undefined;
  for (const n of nodes) {
    if (best?.available && !n.available) break;
    // У Инфобота своя очередь запросов и индексации. Обычный worker её не читает.
    if (bot && (n.id === bot.nodeId) !== bot.required) continue;
    if (target !== 'auto') { best = { id: n.id, score: 0, reason: 'Выбрана вручную' }; break; }
    if (bot?.required) { best = { id: n.id, score: 0, reason: 'Задание Инфобота' }; break; }
    const keys = [...new Set((n.keywords ?? []).map(k => k.trim().toLowerCase().replace(/\s+/g,' ')).filter(Boolean))];
    const hits = keys.filter(k => matchesKeyword(k, text));
    if (keys.length && !hits.length) continue;
    if (!best || hits.length > best.score) best = { id: n.id, available:n.available, score: hits.length, reason: hits.length ? 'Совпали слова «' + hits.join('», «') + '»' : 'Универсальная нода с минимальной нагрузкой' };
  }
  if (!best) throw new Fault(409, 'NO_NODE', 'Нет подходящей активной ноды. Выберите другую ноду или измените профиль.');
  return { links: [...keep, { relation: 'routed_to', toId: best.id }], reason: best.reason };
}
