// Нода — профиль в графе проекта. Любые чтения выполняются от имени участника.
import { requireMember, uuid, type Ctx } from './access.ts';
import { Fault, LIMITS, notFound } from './contract.ts';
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
  group by e.to_id`;

export async function nodeList(db: Database, ctx: Ctx, projectId: string, q: Page) {
  await requireMember(db, ctx, projectId);
  const limit = q.limit ?? LIMITS.list;
  const rows = await db.query<Row & {pending: number; running: number; materials: number}>(`
    select n.*, coalesce(l.pending,0) as pending, coalesce(l.running,0) as running,
      (select count(*)::int from edges e join objects c on c.id=e.to_id and c.deleted_at is null
        where e.from_id=n.id and e.relation='context') as materials
    from objects n left join (${loadSql}) l on l.to_id=n.id
    where n.project_id=$1 and n.type='node' and n.deleted_at is null and ($2::uuid is null or n.id>$2)
    order by n.id limit $3`, [projectId, after(q.cursor), limit+1]);
  return page(rows.map(n => ({ ...card(n), pending: n.pending, running: n.running, materials: n.materials })), limit);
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
      and ($3::text is null or ($3='none' and n.id is null) or n.id::text=$3)
      and ($4::text is null or ($4='open' and t.fields->>'status'<>'done') or t.fields->>'status'=$4)
    order by t.created_at, t.id limit $5`, [projectId, after(q.cursor), q.nodeId ?? null, q.status ?? null, limit+1]);
  return page(rows.map(t => ({ ...card(t), nodeId: t.node_id, nodeTitle: t.node_title })), limit);
}

// Без обхода произвольной глубины. Объект, прикреплённый в нескольких местах, возвращается один раз.
// ID и версия указывают на полный оригинал, большие поля и текст файла в выдаче ограничены.
export async function nodeContext(db: Database, ctx: Ctx, projectId: string, nodeId: string, q: Page & {taskId?: string}) {
  const limit = q.limit ?? LIMITS.list;
  return db.transaction(async tx => {
    await requireMember(tx, ctx, projectId);
    const [node] = await tx.query<Row>(`select * from objects where project_id=$1 and id=$2 and type='node' and deleted_at is null`, [projectId, uuid(nodeId)]);
    if (!node) throw notFound();
    const [task] = q.taskId ? await tx.query<Row>(`select t.* from objects t join edges e on e.from_id=t.id and e.relation='routed_to'
      where t.project_id=$1 and t.id=$2 and t.type='task' and t.deleted_at is null and e.to_id=$3`, [projectId, uuid(q.taskId), node.id]) : [];
    if (q.taskId && !task) throw notFound('Задача не назначена этой ноде.');
    const rows = await tx.query<Row & {priority: number; file_status: string | null; excerpt: string | null}>(`
      with shared as (select id from objects where project_id=$1 and type='shared_context' and deleted_at is null),
      refs as (
        select id, 1 as priority from shared
        union all select e.to_id, 1 from edges e join shared s on s.id=e.from_id where e.relation='context'
        union all select to_id, 2 from edges where from_id=$2 and relation='context'
        union all select to_id, 3 from edges where from_id=$3 and relation='about'
      )
      select o.*, r.priority, a.status as file_status, left(a.pages->>0, 1200) as excerpt
      from (select id, max(priority) as priority from refs group by id) r
      join objects o on o.id=r.id left join attachments a on a.object_id=o.id
      where o.project_id=$1 and o.deleted_at is null and o.id<>$2 and o.id is distinct from $3::uuid
        and ($4::uuid is null or o.id>$4) order by o.id limit $5`, [projectId, node.id, task?.id ?? null, after(q.cursor), limit+1]);
    const items = rows.map(o => ({ ...card(o), scope: ['','shared','node','task'][o.priority], fileStatus: o.file_status, excerpt: o.excerpt }));
    return { node: { ...card(node), fields: node.fields }, task: task ? { ...card(task), fields: task.fields } : null, ...page(items, limit) };
  });
}

// Правило из панели Jira AI Engineer: точные фразы с границами слов, включая Node.js и C++.
export function matchesKeyword(word: string, text: string) {
  const literal = word.trim().toLowerCase().replace(/\s+/g,' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return literal && new RegExp(`(?:^|[^\\p{L}\\p{N}])${literal}(?![\\p{L}\\p{N}])`, 'u').test(text);
}

export async function dispatch(tx: Sql, task: Row, links: Assignment[], target: string | null) {
  const keep = links.filter(l => l.relation !== 'routed_to');
  if (target === null) return { links: keep, reason: 'Назначение снято' };
  const nodes = await tx.query<{ id: string; keywords: string[] | null }>(`
    select n.id, n.fields->'keywords' as keywords from objects n left join (${loadSql}) l on l.to_id=n.id
    where n.project_id=$1 and n.deleted_at is null and n.type='node' and n.fields->>'state'='active'
      and ($2::uuid is null or n.id=$2) order by coalesce(l.pending+l.running,0), n.created_at, n.id`,
    [task.project_id, target === 'auto' ? null : uuid(target)]);
  const text = [task.title, task.fields.description].join(' ').toLowerCase().replace(/\s+/g, ' ');
  let best: { id: string; score: number; reason: string } | undefined;
  for (const n of nodes) {
    if (target !== 'auto') { best = { id: n.id, score: 0, reason: 'Выбрана вручную' }; break; }
    const keys = [...new Set((n.keywords ?? []).map(k => k.trim().toLowerCase().replace(/\s+/g,' ')).filter(Boolean))];
    const hits = keys.filter(k => matchesKeyword(k, text));
    if (keys.length && !hits.length) continue;
    if (!best || hits.length > best.score) best = { id: n.id, score: hits.length, reason: hits.length ? 'Совпали слова «' + hits.join('», «') + '»' : 'Универсальная нода с минимальной нагрузкой' };
  }
  if (!best) throw new Fault(409, 'NO_NODE', 'Нет подходящей активной ноды. Выберите другую ноду или измените профиль.');
  return { links: [...keep, { relation: 'routed_to', toId: best.id }], reason: best.reason };
}
