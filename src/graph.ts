// Единый граф: запись со слиянием, чтение, списки, дельта и история. HTTP и MCP вызывают одни и те же методы.
import { randomUUID } from 'node:crypto';
import { emit, iso, isUuid, requireMember, requireOwner, sha, uuid, write, type Channel, type Ctx, type Member } from './access.ts';
import { Fault, LIMITS, notFound, type Filters, type Operation, type QueryRequest, type TypeDef, type ViewDef } from './contract.ts';
import type { Database, Sql } from './db.ts';
import { indexText } from './index-text.ts';
import { merge, same, type State } from './merge.ts';
import { preset } from './preset.ts';
import { card, type Row } from './card.ts';
import { dispatch } from './nodes.ts';
import { chatScope, infobotConfig, isChatJob, questionMarker } from './infobot.ts';
export { card, type Row };

type Link = { relation: string; toId: string };
type Snapshot = State & { links: Link[] };
type Change = { path: string; from: unknown; to: unknown };
type Source = Extract<Operation, { op: 'create' }>['object']['sources'];
export type OpResult = { requestId: string; ok: true; objectId: string; version: number; eventId: string | null };
export type OpFailure = { requestId: string; ok: false; status: number; error: { code: string; message: string; traceId: string; details: Record<string, unknown> } };

const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
export function decode<T>(cursor: string): T {
  try { return (JSON.parse(Buffer.from(cursor, 'base64url').toString()) ?? {}) as T; }
  catch { throw new Fault(422, 'VALIDATION', 'Некорректный курсор.'); }
}
const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1).map(([k, x]) => [k, canonical(x)])) : v;
const digest = (v: unknown) => sha(JSON.stringify(canonical(v)));
const invalid = (message: string, path: string) => new Fault(422, 'VALIDATION', message, { path });

export async function typeDef(sql: Sql, projectId: string, type: string) {
  const [s] = await sql.query<{ version: number; definition: TypeDef }>('select version, definition from schemas where project_id = $1 and type = $2', [projectId, type]);
  if (!s) throw invalid(`Типа «${type}» нет в проекте. Доступные типы перечислены в manifest.`, 'type');
  return { type, version: s.version, ...s.definition };
}

export function filterSql(f: Filters, params: unknown[]) {
  const p = (v: unknown) => `$${params.push(v)}`;
  const ids = (list: string[]) => list.filter(isUuid);
  return [
    f.types && `o.type = any(${p(f.types)}::text[])`, f.ids && `o.id = any(${p(ids(f.ids))}::uuid[])`,
    f.assigneeId && `o.fields->>'assigneeId' = ${p(f.assigneeId)}`, f.status && `o.fields->>'status' = any(${p(f.status)}::text[])`,
    f.relatedTo && (r => `exists (select 1 from edges e join objects r on r.id = any(${r}::uuid[]) and r.deleted_at is null where (e.from_id = o.id and e.to_id = r.id) or (e.to_id = o.id and e.from_id = r.id))`)(p(ids([f.relatedTo]))),
  ].filter(Boolean).map(c => ` and ${c}`).join('');
}
const matches = (f: Filters, id: string, type: string, s: Snapshot | null) => !!s && (!f.types || f.types.includes(type)) && (!f.ids || f.ids.includes(id))
  && (!f.assigneeId || s.fields.assigneeId === f.assigneeId) && (!f.status || f.status.includes(String(s.fields.status)));

const SORTS: Record<string, { key: string; dir: 'asc' | 'desc' }> = {
  updated: { key: `to_char(o.updated_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US')`, dir: 'desc' },
  created: { key: `to_char(o.created_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US')`, dir: 'desc' },
  title: { key: 'lower(o.title)', dir: 'asc' }, due: { key: `coalesce(o.fields->>'dueDate', '9999-12-31')`, dir: 'asc' },
};

export class Graph {
  db: Database; onWrite: () => void = () => {};
  readonly #bot: ReturnType<typeof infobotConfig>;
  constructor(db: Database, bot = infobotConfig()) { this.db = db; this.#bot = bot; }

  #infobotNode(projectId: string) {
    return projectId.toLowerCase() === this.#bot.projectId ? this.#bot.nodeId : undefined;
  }

  // ---------- Чтение ----------
  async manifest(ctx: Ctx, projectId: string) {
    const me = await requireMember(this.db, ctx, projectId);
    const [p] = await this.db.query('select * from projects where id = $1', [projectId]);
    const types = await this.db.query<{ type: string; version: number; definition: TypeDef; count: number }>(`select s.type, s.version, s.definition,
      (select count(*)::int from objects o where o.project_id = s.project_id and o.type = s.type and o.deleted_at is null) as count from schemas s where s.project_id = $1 order by s.type`, [projectId]);
    const views = await this.db.query<{ definition: ViewDef }>('select definition from views where project_id = $1 order by position', [projectId]);
    const skills = await this.db.query(`select id, title, fields->>'purpose' as purpose from objects where project_id = $1 and type = 'skill' and deleted_at is null order by title limit 50`, [projectId]);
    const infobotNodeId = this.#infobotNode(projectId);
    return {
      ...(infobotNodeId && { infobotNodeId }),
      projectId, name: p.name, icon:p.icon, description:p.description, demo: p.demo, preset: p.preset, selfMemberId: me.memberId, role: me.role,
      permissions: ['read', 'write', ...(me.role === 'owner' ? ['invite', 'manage_members', 'manage_schema', 'manage_skills', 'manage_sources'] : [])],
      schemaVersion: Math.max(...types.map(t => t.version)),
      types: types.map(t => ({ type: t.type, label: t.definition.label, description: t.definition.description, count: t.count, fields: Object.keys(t.definition.fields) })),
      views: views.map(v => v.definition), skills, trustedSources: p.trusted_sources, operations: ['create', 'patch', 'link', 'unlink', 'delete', 'source_check', 'dispatch', 'work'],
      limits: { batch: LIMITS.batch, page: LIMITS.maxPage, search: LIMITS.search, fileBytes: LIMITS.fileBytes, runLeaseSeconds: 90 }, cursor: this.#cursor(projectId, me, {}, p.seq),
    };
  }
  async schema(ctx: Ctx, projectId: string, type: string) { await requireMember(this.db, ctx, projectId); return typeDef(this.db, projectId, type); }

  async map(ctx: Ctx, projectId: string) {
    await requireMember(this.db, ctx, projectId);
    // Снимок для визуализации. Поля карточек и тексты источников остаются в запросе по ID.
    const rows = await this.db.query<{ id: string; type: string; title: string; links: Link[]; report: string | null }>(`
      select o.id, o.type, o.title,
        case when o.type='task' and o.fields->>'description'='Инфобот · RAG' and o.fields->>'status'='done'
          then o.fields->>'result' end as report,
        coalesce((select json_agg(json_build_object('relation',e.relation,'toId',e.to_id) order by e.to_id,e.relation)
          from edges e join objects target on target.id=e.to_id and target.project_id=o.project_id and target.deleted_at is null
          where e.from_id=o.id and e.project_id=o.project_id),'[]'::json) as links
      from objects o where o.project_id=$1 and o.deleted_at is null order by o.updated_at desc,o.id`, [projectId]);
    const ids = new Set(rows.map(o => o.id));
    const items = rows.map(({ report, ...item }) => {
      const sources = new Set<string>();
      if (report) {
        try {
          const parsed = JSON.parse(report);
          if (Array.isArray(parsed?.sources)) {
            for (const source of parsed.sources) if (ids.has(source?.id)) sources.add(source.id);
          }
        } catch {
          // Старые ответы могут быть обычным текстом.
        }
      }
      return { ...item, sources: [...sources] };
    });
    return { items };
  }

  // A traversal is local to the reader. Never infer a global parent from an arbitrary edge.
  async breadcrumbs(ctx: Ctx, projectId: string, path: string[]) {
    await requireMember(this.db, ctx, projectId);
    const route = path.map(id => uuid(id).toLowerCase());
    if (new Set(route).size !== route.length || route.length > 6)
      throw new Fault(422, 'INVALID_PATH', 'Уберите повторяющиеся узлы или сократите путь.');
    const rows = await this.db.query<{ id: string; title: string }>(`
      select o.id, o.title from unnest($2::uuid[]) with ordinality as step(id,n)
      join objects o on o.id=step.id and o.project_id=$1 and o.deleted_at is null
      where step.n=1 or exists (select 1 from edges e where e.project_id=$1 and
        ((e.from_id=o.id and e.to_id=($2::uuid[])[step.n::int-1]) or
         (e.to_id=o.id and e.from_id=($2::uuid[])[step.n::int-1])))
      order by step.n`, [projectId, route]);
    if (rows.length !== route.length) throw notFound('Путь недоступен или устарел.');
    return rows;
  }

  async notePreviews(ctx: Ctx, projectId: string, id: string) {
    await requireMember(this.db, ctx, projectId);
    return this.db.query<{ id: string; version: number; excerpt: string }>(`
      select n.id, n.version, left(coalesce(nullif(n.fields->>'summary',''),n.fields->>'body',''),480) as excerpt
      from edges e join objects n on n.id=e.to_id and n.project_id=e.project_id
      join objects t on t.id=e.from_id and t.project_id=e.project_id
      where e.project_id=$1 and t.id=$2 and t.deleted_at is null and e.relation='about'
        and n.type='note' and n.deleted_at is null order by n.title,n.id limit 5`, [projectId, uuid(id)]);
  }

  async get(ctx: Ctx, projectId: string, id: string) {
    await requireMember(this.db, ctx, projectId);
    const [o] = await this.db.query<Row>('select * from objects where id = $1 and project_id = $2 and deleted_at is null', [uuid(id), projectId]);
    if (!o) throw notFound();
    const links = await this.db.query(`select e.relation, o.id, o.type, o.title, e.from_id = $1 as outgoing from edges e join objects o on o.id = case when e.from_id = $1 then e.to_id else e.from_id end
      where (e.from_id = $1 or e.to_id = $1) and o.deleted_at is null order by e.relation, o.title limit 400`, [id]);
    const sources = await this.db.query(`select s.*, s.source = any(p.trusted_sources) as trusted from sources s join projects p on p.id = s.project_id where s.object_id = $1 order by s.source`, [id]);
    const [f] = await this.db.query(`select mime, size, status, reason, jsonb_array_length(pages) as pages from attachments where object_id = $1`, [id]);
    return {
      ...(this.#infobotNode(o.project_id) && o.type === 'task' && o.fields.description === questionMarker
        ? { chatScope: await chatScope(this.db, o.id) } : {}),
      ...card(o), fields: o.fields, schemaVersion: o.schema_version, createdAt: iso(o.created_at),
      links: links.filter(l => l.outgoing).map(l => ({ relation: l.relation, toId: l.id, type: l.type, title: l.title })),
      incoming: links.filter(l => !l.outgoing).map(l => ({ relation: l.relation, fromId: l.id, type: l.type, title: l.title })),
      sources: sources.map(s => ({ source: s.source, externalId: s.external_id, url: s.url, revision: s.revision, fetchedAt: iso(s.fetched_at), checkedAt: iso(s.checked_at), status: s.status, reason: s.reason, trusted: s.trusted })),
      file: f ? { mime: f.mime, size: f.size, status: f.status, reason: f.reason, pageCount: f.pages ?? null } : null,
    };
  }
  async list(ctx: Ctx, q: QueryRequest) {
    if (!q.projectId) throw invalid('Для списка укажите projectId.', 'projectId');
    const me = await requireMember(this.db, ctx, q.projectId);
    let filters = q.filters ?? {}, sort = q.sort;
    if (q.view) {
      const [v] = await this.db.query<{ definition: ViewDef }>('select definition from views where project_id = $1 and id = $2', [q.projectId, q.view]);
      if (!v) throw invalid('Такого представления нет. Список представлений есть в manifest.', 'view');
      filters = { types: v.definition.types, ...filters }; sort ??= v.definition.sort as QueryRequest['sort'];
    }
    sort ??= 'updated';
    const scope = digest([filters, sort]).slice(0, 12);
    const after = q.cursor ? decode<{ k: string; id: string; h: string; c: string }>(q.cursor) : null;
    if (after && (after.h !== scope || !isUuid(String(after.id)))) throw invalid('Курсор относится к другой выборке. Начните список сначала.', 'cursor');
    // Граница снимка берётся до чтения первой страницы, поэтому дельта не пропустит ни одной правки.
    let syncCursor = after?.c;
    if (!syncCursor) {
      const [{ seq }] = await this.db.query<{ seq: number }>('select seq from projects where id = $1', [q.projectId]);
      syncCursor = this.#cursor(q.projectId, me, filters, seq);
    }
    const { key, dir } = SORTS[sort], params: unknown[] = [q.projectId];
    let where = filterSql(filters, params);
    if (after) where += ` and (${key}, o.id::text) ${dir === 'asc' ? '>' : '<'} ($${params.push(after.k)}, $${params.push(after.id)})`;
    const limit = q.limit ?? LIMITS.list;
    const rows = await this.db.query<Row & { k: string }>(`select o.*, ${key} as k from objects o where o.project_id = $1 and o.deleted_at is null${where}
      order by ${key} ${dir}, o.id::text ${dir} limit $${params.push(limit + 1)}`, params);
    const page = rows.slice(0, limit), last = page.at(-1);
    return { items: page.map(card), nextCursor: rows.length > limit && last ? encode({ k: last.k, id: last.id, h: scope, c: syncCursor }) : null, syncCursor };
  }

  // ---------- Запись ----------
  /** Для зависимых команд: результат создания доступен следующему шагу до общего commit. */
  async atomic<T>(ctx: Ctx, projectId: string, run: (once: (op: Operation) => Promise<OpResult>, tx: Sql, me: Member) => Promise<T>, authorize?: (tx: Sql, me: Member) => Promise<void>) {
    const result = await write(this.db, ctx, projectId, async (tx, me) => {
      await authorize?.(tx, me);
      return run(op => this.#once(tx, ctx, projectId, me, op), tx, me);
    });
    this.onWrite();
    return result;
  }

  async mutate(ctx: Ctx, projectId: string, ops: Operation[], traceId: string, authorize?: (tx: Sql, me: Member) => Promise<void>): Promise<{ results: (OpResult | OpFailure)[] }> {
    await requireMember(this.db, ctx, projectId);
    // Local references are 1-based positions, scoped to this request. Resolve before
    // hashing so retries use the persisted UUID, never the position as an identity.
    const targets = (op: Operation) => op.op === 'create' ? (op.object.links ?? []).map(l => l.toId)
      : op.op === 'link' ? [op.objectId, op.toId] : [];
    if (ops.some(op => targets(op).some(id => id.startsWith('$')))) {
      let index = 0;
      try {
        const results = await this.atomic(ctx, projectId, async once => {
          const done: OpResult[] = [];
          const resolve = (id: string) => {
            if (!id.startsWith('$')) return id;
            const pos = Number(id.slice(1)) - 1;
            if (!/^\$[1-9]\d*$/.test(id) || pos >= done.length || ops[pos]?.op !== 'create')
              throw new Fault(422, 'INVALID_REFERENCE', 'Укажите номер предыдущей операции create, начиная с $1.', { reference: id });
            return done[pos].objectId;
          };
          for (const op of ops) {
            index = done.length;
            const resolved = op.op === 'create' && op.object.links
              ? { ...op, object: { ...op.object, links: op.object.links.map(l => ({ ...l, toId: resolve(l.toId) })) } }
              : op.op === 'link' ? { ...op, objectId: resolve(op.objectId), toId: resolve(op.toId) } : op;
            done.push(await once(resolved));
          }
          return done;
        }, authorize);
        return { results };
      } catch (e) {
        if (!(e instanceof Fault)) console.error({ traceId, index, error: (e as Error).message });
        const cause = e instanceof Fault ? e : new Fault(500, 'INTERNAL', 'Повторите пакет с прежними requestId.');
        const results = ops.map((op, i): OpFailure => {
          const f = i === index ? cause : new Fault(409, 'BATCH_ABORTED', 'Пакет отменён. Проверьте операцию ' + (index + 1) + '.', { failedIndex: index + 1 });
          return { requestId: op.requestId, ok: false, status: f.status, error: { code: f.code, message: f.message, traceId, details: f.details } };
        });
        return { results };
      }
    }
    const results: (OpResult | OpFailure)[] = [];
    for (const op of ops) {
      try { results.push(await write(this.db, ctx, projectId, async (tx, me) => {
        await authorize?.(tx, me);
        return this.#once(tx, ctx, projectId, me, op);
      })); }
      catch (e) {
        if (!(e instanceof Fault)) console.error(JSON.stringify({ level: 'error', op: `mutate.${op.op}`, traceId, error: (e as Error).message }));
        const f = e instanceof Fault ? e : new Fault(500, 'INTERNAL', 'Не удалось сохранить изменение. Повторите с тем же requestId.');
        results.push({ requestId: op.requestId, ok: false, status: f.status, error: { code: f.code, message: f.message, traceId, details: f.details } });
      }
    }
    this.onWrite();
    return { results };
  }
  /** Запоминаются только успехи: потерянный ответ вернётся прежним, а ошибку можно исправить и повторить. */
  async #once(tx: Sql, ctx: Ctx, projectId: string, me: Member, op: Operation): Promise<OpResult> {
    const { requestId, ...body } = op, hash = digest(body);
    const [prev] = await tx.query<{ body_hash: string; result: OpResult }>('select body_hash, result from requests where member_id = $1 and project_id = $2 and request_id = $3', [me.memberId, projectId, requestId]);
    if (prev && prev.body_hash !== hash) throw new Fault(409, 'IDEMPOTENCY_MISMATCH', 'Этот requestId уже использован для другого изменения. Возьмите новый.');
    if (prev) return prev.result;
    const result: OpResult = { requestId, ok: true, ...await this.#apply(tx, ctx.channel, projectId, me, op) };
    // У фоновой проверки очереди нет повторяемого клиентского запроса. При неизменном
    // назначении не накапливаем строки requests на каждый сигнал свободной ноды.
    if (ctx.channel === 'system' && op.op === 'dispatch' && !result.eventId) return result;
    await tx.query('insert into requests(member_id, project_id, request_id, body_hash, result) values ($1,$2,$3,$4,$5::jsonb)', [me.memberId, projectId, requestId, hash, JSON.stringify(result)]);
    return result;
  }
  async #apply(tx: Sql, channel: Channel, projectId: string, me: Member, op: Operation): Promise<{ objectId: string; version: number; eventId: string | null }> {
    if (op.op === 'create') return this.create(tx, channel, projectId, me, op.object);
    const [o] = await tx.query<Row>('select * from objects where id = $1 and project_id = $2 and deleted_at is null for update', [uuid(op.objectId), projectId]);
    if (!o) throw notFound();
    const def = await typeDef(tx, projectId, o.type);
    if (def.ownerOnly) requireOwner(me);
    if (op.op === 'source_check') return this.#sourceCheck(tx, channel, o, me, op);
    if (op.baseVersion > o.version) throw invalid('baseVersion больше текущей версии. Перечитайте объект.', 'baseVersion');
    const links = await tx.query<Link>('select relation, to_id as "toId" from edges where from_id = $1 order by relation, to_id', [o.id]);
    const state: Snapshot = { title: o.title, fields: o.fields, links };

    if (op.op === 'dispatch' || op.op === 'work') {
      if (o.type !== 'task') throw invalid('Для работы с нодой укажите задачу.', 'objectId');
      if (op.baseVersion !== o.version) throw conflict(o.version, []);
      const current = links.find(l => l.relation === 'routed_to')?.toId;
      const [step] = await tx.query(`select *, lease_until <= clock_timestamp() as expired from run_steps where task_id=$1`, [o.id]);
      if (step?.cancelled_at) throw new Fault(409, 'TASK_STATE', 'Совместная работа остановлена.');
      if (op.op === 'dispatch') {
        if (o.fields.status === 'done' && op.nodeId) throw invalid('Сначала верните задачу в работу.', 'nodeId');
        const bot = this.#infobotNode(o.project_id);
        const route = await dispatch(tx, o, links, op.nodeId, bot ? { nodeId: bot, required: isChatJob(o.fields.description) } : undefined);
        const sameNode = current === route.links.find(l => l.relation === 'routed_to')?.toId;
        const changedMode = step && step.automatic !== (op.nodeId === 'auto');
        if (sameNode && !changedMode) return { objectId: o.id, version: o.version, eventId: null };
        if (changedMode) await tx.query('update run_tasks set automatic=$2 where task_id=$1', [o.id, op.nodeId === 'auto']);
        const fields = o.fields.status === 'doing' ? { ...o.fields, status: 'todo' } : o.fields;
        return this.#save(tx, channel, me, o, def, state, { ...state, fields, links: route.links },
          [{ path: 'routing.reason', from: null, to: route.reason }]);
      }
      if (!current || current !== op.nodeId) throw new Fault(409, 'NOT_ASSIGNED', 'Задача не назначена этой ноде.');
      if (step?.waiting) throw new Fault(409, 'TASK_STATE', 'Для итога нужны результаты всех поручений.');
      if (step?.claimed_by && op.status !== 'doing' &&
          (step.claimed_by !== me.memberId || step.claim_version !== o.version || step.expired))
        throw new Fault(409, 'TASK_STATE', 'Попытка принадлежит другому исполнителю или истекла.');
      const [node] = await tx.query(`select fields->>'state' as state from objects where project_id=$1 and id=$2 and type='node' and deleted_at is null`, [projectId, current]);
      if (!node || (op.status === 'doing' && node.state !== 'active')) throw new Fault(409, 'NO_NODE', 'Нода недоступна или на паузе.');
      if (op.status === 'doing' ? !['todo','blocked'].includes(String(o.fields.status)) : o.fields.status !== 'doing')
        throw new Fault(409, 'TASK_STATE', 'Проверьте статус задачи и перечитайте очередь ноды.');
      if (op.status !== 'doing' && !op.result) throw invalid('Укажите результат или причину остановки.', 'result');
      const fields = { ...o.fields, status: op.status, ...(op.result ? { result: op.result } : {}) };
      if (step && op.status === 'doing') {
        delete fields.result;
        await tx.query(`update run_tasks set attempts=attempts+1, claimed_by=$2, claim_version=$3,
          lease_until=case when $4 then clock_timestamp()+interval '90 seconds' end where task_id=$1`,
          [o.id, me.memberId, o.version+1, !!op.lease]);
      }
      await this.#validate(tx, projectId, def, { title: o.title, fields }, ['status', 'result']);
      return this.#save(tx, channel, me, o, def, state, { ...state, fields });
    }
    if (op.op === 'patch') {
      let base: Partial<State> = o;
      if (op.baseVersion < o.version) {
        const [r] = await tx.query<{ snapshot: Snapshot }>('select snapshot from revisions where object_id = $1 and version = $2', [o.id, op.baseVersion]);
        if (!r) throw new Fault(409, 'BASE_UNAVAILABLE', 'Исходная версия больше не хранится. Перечитайте объект и повторите правку.', { currentVersion: o.version });
        base = r.snapshot;
      }
      const assessment = o.type === 'task' && ('planConfidence' in (op.patch.fields ?? {}) || 'planBasis' in (op.patch.fields ?? {}));
      if (assessment && op.baseVersion !== o.version)
        throw new Fault(409,'BASE_UNAVAILABLE','Перечитайте задачу и повторно сверьте её с планом.',{currentVersion:o.version});
      const { next, conflicts } = merge(base, o, op.patch);
      if (o.type === 'task' && !assessment && (next.title !== o.title || ['description','contextTail'].some(k=>next.fields[k]!==o.fields[k]))) {
        delete next.fields.planConfidence;
        delete next.fields.planBasis;
      }
      if (conflicts.length) throw conflict(o.version, conflicts);
      await this.#validate(tx, projectId, def, next, Object.keys(op.patch.fields ?? {}));
      return this.#save(tx, channel, me, o, def, state, { ...next, links });
    }
    if (op.op === 'link' || op.op === 'unlink') {
      if (op.relation === 'routed_to') throw invalid('Используйте dispatch для назначения или снятия ноды.', 'relation');
      const has = links.some(l => l.relation === op.relation && l.toId === op.toId);
      if (has === (op.op === 'link')) return { objectId: o.id, version: o.version, eventId: null };
      if (op.op === 'link') await this.#validateLinks(tx, projectId, def, [op], o.id);
      return this.#save(tx, channel, me, o, def, state, { ...state, links: op.op === 'link' ? [...links, { relation: op.relation, toId: op.toId }] : links.filter(l => !(l.relation === op.relation && l.toId === op.toId)) });
    }
    if (op.baseVersion !== o.version) throw new Fault(409, 'VERSION_CONFLICT', 'Объект изменился после чтения. Проверьте его ещё раз перед удалением.', { currentVersion: o.version, conflicts: [] });
    if (o.type === 'node') {
      const [open] = await tx.query(`select 1 from edges e join objects t on e.from_id=t.id where e.to_id=$1 and e.relation='routed_to'
        and t.deleted_at is null and t.fields->>'status'<>'done' limit 1`, [o.id]);
      if (open) throw new Fault(409, 'NODE_BUSY', 'Сначала переназначьте или завершите открытые задачи ноды.');
    }
    if (o.type === 'task') await this.#checkStep(tx, o, null);
    const version = o.version + 1;
    await tx.query('update objects set deleted_at = now(), updated_at = now(), updated_by = $2, version = $3 where id = $1', [o.id, me.memberId, version]);
    await tx.query('delete from chunks where object_id = $1', [o.id]);
    await tx.query('delete from outbox where object_id = $1', [o.id]);
    return { objectId: o.id, version, eventId: await emit(tx, { projectId, objectId: o.id, kind: 'deleted', version, actorId: me.memberId, channel }) };
  }

  /** Общая точка создания. Запись с внешним ID обновляет уже существующий объект, а не плодит дубль. */
  async create(tx: Sql, channel: Channel, projectId: string, me: Member, input: { type: string; title: string; fields: Record<string, unknown>; links?: Link[]; sources?: Source }, internal = false) {
    const def = await typeDef(tx, projectId, input.type);
    if (def.ownerOnly) requireOwner(me);
    if (input.type === 'file' && !internal) throw invalid('Файл создаётся через загрузку: files prepare, затем complete.', 'type');
    const external = (input.sources ?? []).filter(s => s.externalId);
    if (external.length > 1) throw invalid('Укажите только один источник с externalId.', 'sources');
    for (const s of input.sources ?? []) if (Date.parse(s.fetchedAt) > Date.now() + 300_000) throw invalid('fetchedAt не может быть в будущем.', 'sources');
    if (external[0]) {
      const [known] = await tx.query('select * from sources where project_id = $1 and source = $2 and external_id = $3', [projectId, external[0].source, external[0].externalId]);
      if (known) return this.#reimport(tx, channel, me, def, known, external[0], input);
    }
    const fields = Object.fromEntries(Object.entries(input.fields).filter(([, v]) => v !== null));
    for (const [k, f] of Object.entries(def.fields)) if (f.default !== undefined && fields[k] === undefined) fields[k] = f.default;
    await this.#validate(tx, projectId, def, { title: input.title, fields }, Object.keys(fields), internal);
    const links = [...new Map((input.links ?? []).map(l => [`${l.relation} ${l.toId}`, l])).values()];
    await this.#validateLinks(tx, projectId, def, links);
    const id = randomUUID();
    const [o] = await tx.query<Row>(`insert into objects(id, project_id, type, title, fields, schema_version, version, text_version, text_hash, updated_by)
      values ($1,$2,$3,$4,$5::jsonb,$6,1,0,'',$7) returning *`, [id, projectId, input.type, input.title, JSON.stringify(fields), def.version, me.memberId]);
    for (const l of links) await tx.query('insert into edges(project_id, from_id, relation, to_id) values ($1,$2,$3,$4)', [projectId, id, l.relation, l.toId]);
    await tx.query('insert into revisions(object_id, version, snapshot) values ($1,1,$2::jsonb)', [id, JSON.stringify({ title: input.title, fields, links })]);
    for (const s of input.sources ?? []) await tx.query(`insert into sources(id, project_id, object_id, source, external_id, url, revision, checksum, imported, fetched_at, checked_at)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$10)`, [randomUUID(), projectId, id, s.source, s.externalId ?? null, s.url ?? null, s.revision ?? null,
      digest([input.title, input.fields]), JSON.stringify({ title: input.title, fields: input.fields }), s.fetchedAt]);
    await indexText(tx, o, def);
    return { objectId: id, version: 1, eventId: await emit(tx, { projectId, objectId: id, kind: 'created', version: 1, actorId: me.memberId, channel }) };
  }
  async #reimport(tx: Sql, channel: Channel, me: Member, def: TypeDef & { version: number; type: string }, known: Record<string, any>, s: NonNullable<Source>[number], input: { type: string; title: string; fields: Record<string, unknown>; links?: Link[] }) {
    const [o] = await tx.query<Row>('select * from objects where id = $1 for update', [known.object_id]);
    if (o.deleted_at) throw new Fault(409, 'SOURCE_DELETED', 'Этот объект удалён в проекте. Импорт его не восстанавливает.', { objectId: o.id });
    if (o.type !== input.type) throw invalid(`Запись источника уже сохранена как «${o.type}».`, 'type');
    if (new Date(s.fetchedAt) < new Date(known.fetched_at)) throw new Fault(409, 'STALE_SOURCE', 'В проекте уже есть более новая редакция этого источника.', { objectId: o.id, fetchedAt: iso(known.fetched_at) });
    const current = await tx.query<Link>('select relation, to_id as "toId" from edges where from_id = $1 order by relation, to_id', [o.id]);
    const added = (input.links ?? []).filter(l => !current.some(c => same([c.relation, c.toId], [l.relation, l.toId])));
    await this.#validateLinks(tx, o.project_id, def, added, o.id);
    // Источник меняет только то, что сам изменил; ручная правка того же поля даёт обычный конфликт.
    const imported = known.imported as State;
    const { next, conflicts } = merge(imported, o, { title: same(imported.title, input.title) ? undefined : input.title,
      fields: Object.fromEntries(Object.entries(input.fields).filter(([k, v]) => !same(imported.fields[k], v))) });
    if (conflicts.length) throw conflict(o.version, conflicts, o.id);
    await this.#validate(tx, o.project_id, def, next, Object.keys(input.fields));
    await tx.query(`update sources set url = coalesce($2, url), revision = coalesce($3, revision), checksum = $4, imported = $5::jsonb, fetched_at = $6, checked_at = $6, status = 'ok', reason = null where id = $1`,
      [known.id, s.url ?? null, s.revision ?? null, digest([input.title, input.fields]), JSON.stringify({ title: input.title, fields: { ...imported.fields, ...input.fields } }), s.fetchedAt]);
    const extra: Change[] = known.status === 'unverified' ? [{ path: `sources.${s.source}`, from: 'unverified', to: 'ok' }] : [];
    return this.#save(tx, channel, me, o, def, { title: o.title, fields: o.fields, links: current }, { ...next, links: [...current, ...added] }, extra);
  }
  async #sourceCheck(tx: Sql, channel: Channel, o: Row, me: Member, op: Extract<Operation, { op: 'source_check' }>) {
    const [s] = await tx.query('select * from sources where object_id = $1 and source = $2', [o.id, op.source]);
    if (!s) throw notFound('У объекта нет такого источника.');
    if (op.ok) await tx.query(`update sources set status = 'ok', reason = null, checked_at = now() where id = $1`, [s.id]);
    else await tx.query(`update sources set status = 'unverified', reason = $2 where id = $1`, [s.id, op.reason ?? 'Источник недоступен']);
    const to = op.ok ? 'ok' : 'unverified';
    if (s.status === to) return { objectId: o.id, version: o.version, eventId: null };
    const links = await tx.query<Link>('select relation, to_id as "toId" from edges where from_id = $1 order by relation, to_id', [o.id]);
    const state = { title: o.title, fields: o.fields, links };
    return this.#save(tx, channel, me, o, await typeDef(tx, o.project_id, o.type), state, state, [{ path: `sources.${op.source}`, from: s.status, to }]);
  }
  // Включая правки через канбан и MCP. Устаревший ответ не должен завершить новое поручение.
  async #checkStep(tx: Sql, o: Row, next: Snapshot | null) {
    const [step] = await tx.query('select * from run_steps where task_id=$1', [o.id]);
    if (!step) return;
    if (next && isChatJob(next.fields.description))
      throw invalid('Поручение запуска нельзя превратить в задание Инфобота.', 'fields.description');
    if (next && (next.fields.status === 'doing' || next.fields.status === 'done')) {
      if (step.waiting || (step.cancelled_at && o.fields.status !== next.fields.status))
        throw new Fault(409, 'TASK_STATE', 'Запуск остановлен или ещё не собраны все результаты.');
      if (next.fields.status === 'done' && !String(next.fields.result ?? '').trim())
        throw new Fault(409, 'TASK_STATE', 'Добавьте результат поручения для остальных нод.');
    }
    if (next && !step.cancelled_at && !next.links.some(l => l.relation === 'about' && l.toId === step.source_id))
      throw new Fault(409, 'TASK_STATE', 'Поручение связано с общей идеей. Сначала остановите совместную работу.');
    if (!step.synthesis && !step.cancelled_at && o.fields.status === 'done' &&
        (!next || next.fields.status !== 'done' || next.fields.result !== o.fields.result || next.title !== o.title)) {
      const [used] = await tx.query(`select 1 from run_tasks s join objects t on s.task_id=t.id
        where s.run_id=$1 and s.synthesis and t.deleted_at is null and t.fields->>'status' in ('doing','done')`, [step.run_id]);
      if (used) throw new Fault(409,'TASK_STATE','Результат уже вошёл в итог. Сначала верните итоговую задачу в «К работе».');
    }
    if (step.claimed_by && step.claim_version <= o.version) {
      await tx.query('update run_tasks set claimed_by=null, claim_version=null, lease_until=null where task_id=$1',[o.id]);
      if (next?.fields.status === 'doing') next.fields = { ...next.fields, status:'todo' };
    }
  }
  async #save(tx: Sql, channel: Channel, me: Member, o: Row, def: TypeDef & { version: number }, before: Snapshot, after: Snapshot, extra: Change[] = []) {
    if (o.type === 'task' && this.#infobotNode(o.project_id) && before.fields.description !== after.fields.description &&
        (isChatJob(before.fields.description) || isChatJob(after.fields.description)) && after.links.some(l => l.relation === 'routed_to'))
      throw invalid('Снимите назначение, прежде чем менять тип задания Инфобота.', 'fields.description');
    const id = (l: Link) => `${l.relation} ${l.toId}`;
    const added = after.links.filter(l => !before.links.some(b => id(b) === id(l))), removed = before.links.filter(l => !after.links.some(a => id(a) === id(l)));
    if (o.type === 'task' && (extra.length || added.length || removed.length || before.title !== after.title || !same(before.fields, after.fields)))
      await this.#checkStep(tx, o, after);
    const changes: Change[] = [
      ...(before.title === after.title ? [] : [{ path: 'title', from: before.title, to: after.title }]),
      ...[...new Set([...Object.keys(before.fields), ...Object.keys(after.fields)])].filter(k => !same(before.fields[k], after.fields[k]))
        .map(k => ({ path: `fields.${k}`, from: before.fields[k] ?? null, to: after.fields[k] ?? null })),
      ...added.map(l => ({ path: `links.${l.relation}`, from: null, to: l.toId })), ...removed.map(l => ({ path: `links.${l.relation}`, from: l.toId, to: null })), ...extra,
    ];
    if (!changes.length) return { objectId: o.id, version: o.version, eventId: null }; // пустая правка не создаёт событие
    const version = o.version + 1;
    const [saved] = await tx.query<Row>('update objects set title = $2, fields = $3::jsonb, schema_version = $4, version = $5, updated_at = now(), updated_by = $6 where id = $1 returning *',
      [o.id, after.title, JSON.stringify(after.fields), def.version, version, me.memberId]);
    for (const l of removed) await tx.query('delete from edges where from_id = $1 and relation = $2 and to_id = $3', [o.id, l.relation, l.toId]);
    for (const l of added) await tx.query('insert into edges(project_id, from_id, relation, to_id) values ($1,$2,$3,$4) on conflict do nothing', [o.project_id, o.id, l.relation, l.toId]);
    await tx.query('insert into revisions(object_id, version, snapshot) values ($1,$2,$3::jsonb)', [o.id, version, JSON.stringify({ title: after.title, fields: after.fields, links: after.links.map(({ relation, toId }) => ({ relation, toId })) })]);
    await indexText(tx, saved, def);
    return { objectId: o.id, version, eventId: await emit(tx, { projectId: o.project_id, objectId: o.id, kind: 'updated', version, changes, actorId: me.memberId, channel }) };
  }
  async #validate(tx: Sql, projectId: string, def: TypeDef, s: State, changed: string[], internal = false) {
    if (def.fields.planConfidence && def.fields.planBasis &&
        (changed.includes('planConfidence') !== changed.includes('planBasis') ||
         (s.fields.planConfidence == null) !== (s.fields.planBasis == null)))
      throw invalid('Оценка соответствия плану и её основание передаются вместе.', 'fields.planBasis');
    if (!s.title?.trim()) throw invalid('Заголовок не может быть пустым.', 'title');
    for (const k of changed) if (!Object.hasOwn(def.fields, k)) throw invalid(`Поля «${k}» нет у этого типа. Доступны: ${Object.keys(def.fields).join(', ')}.`, `fields.${k}`);
    for (const [k, f] of Object.entries(def.fields)) {
      const v = s.fields[k], path = `fields.${k}`;
      if (f.required && (v === undefined || v === '')) throw invalid(`Поле «${f.label}» обязательно.`, path);
      if (v === undefined || !changed.includes(k)) continue;
      if (f.readOnly && !internal) throw invalid(`Поле «${f.label}» заполняет сервер.`, path);
      const str = typeof v === 'string';
      if (str && (k==='contextTail' || k==='planBasis') && (!v.trim() || v.length>(k==='contextTail'?800:400)))
        throw invalid('Нужен краткий непустой текст.',path);
      const good = f.type === 'text' ? str && v.length <= 4000 : f.type === 'markdown' ? str : f.type === 'number' ? typeof v === 'number' : f.type === 'boolean' ? typeof v === 'boolean'
        : f.type === 'tags' ? Array.isArray(v) : f.type === 'enum' ? str && !!f.options?.some(o => o.value === v) : f.type === 'url' ? str && /^https?:\/\//.test(v) && URL.canParse(v)
        : f.type === 'date' ? str && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v)
        : f.type === 'datetime' ? str && /(Z|[+-]\d\d:\d\d)$/.test(v) && !Number.isNaN(Date.parse(v)) : str;
      if (!good) throw invalid(`Неверное значение поля «${f.label}» (${f.type}${f.options ? `: ${f.options.map(o => o.value).join(', ')}` : f.type === 'date' ? ' ГГГГ-ММ-ДД' : ''}).`, path);
      if (f.type === 'member') {
        const [m] = isUuid(v as string) ? await tx.query('select id from memberships where id::text = $1 and project_id = $2 and removed_at is null', [v, projectId]) : [];
        if (!m) throw invalid('Исполнителем может быть только действующий участник проекта. Возьмите memberId из списка участников.', path);
      }
    }
  }
  async #validateLinks(tx: Sql, projectId: string, def: TypeDef, links: Link[], self?: string) {
    for (const l of links) {
      if (l.relation === 'routed_to') throw invalid('Назначайте ноду через dispatch.', 'links.routed_to');
      const r = def.relations[l.relation];
      if (!Object.hasOwn(def.relations, l.relation)) throw invalid(`Связи «${l.relation}» нет у этого типа. Доступны: ${Object.keys(def.relations).join(', ')}.`, `links.${l.relation}`);
      const [to] = await tx.query<{ type: string }>('select type from objects where id = $1 and project_id = $2 and deleted_at is null', [uuid(l.toId), projectId]);
      if (!to || l.toId === self) throw notFound('Связанный объект не найден или недоступен.');
      if (!r.to.includes('*') && !r.to.includes(to.type)) throw invalid(`Связь «${r.label}» ведёт только на: ${r.to.join(', ')}.`, `links.${l.relation}`);
    }
  }
  /** Расширение без миграции: можно добавлять поля, варианты и связи. Несовместимая смена типа отклоняется. */
  extendSchema(ctx: Ctx, projectId: string, type: string, next: TypeDef) {
    return write(this.db, ctx, projectId, async (tx, me) => {
      requireOwner(me);
      if (!/^[a-z][a-z0-9_]{1,40}$/.test(type)) throw invalid('Имя типа: латиница в нижнем регистре, цифры и подчёркивание.', 'type');
      const [old] = await tx.query<{ version: number; definition: TypeDef }>('select version, definition from schemas where project_id = $1 and type = $2', [projectId, type]);
      for (const [k, f] of Object.entries(old?.definition.fields ?? {})) {
        const n = next.fields[k];
        if (!n || n.type !== f.type || (f.options ?? []).some(o => !n.options?.some(x => x.value === o.value)) || (n.required && !f.required)) throw new Fault(409, 'MIGRATION_REQUIRED', `Поле «${k}» меняется несовместимо. Нужна миграция данных.`, { path: `fields.${k}` });
      }
      for (const [k, f] of Object.entries(next.fields)) if (old && !old.definition.fields[k] && f.required) throw new Fault(409, 'MIGRATION_REQUIRED', `Новое поле «${k}» не может быть обязательным: у старых объектов его нет.`, { path: `fields.${k}` });
      for (const k of Object.keys(old?.definition.relations ?? {})) if (!next.relations[k]) throw new Fault(409, 'MIGRATION_REQUIRED', `Связь «${k}» нельзя убрать без миграции.`, { path: `relations.${k}` });
      if (old?.definition.ownerOnly && !next.ownerOnly) throw invalid('Нельзя снять ограничение «только владелец».', 'ownerOnly');
      const version = (old?.version ?? 0) + 1;
      await tx.query('insert into schemas(project_id, type, version, definition) values ($1,$2,$3,$4::json) on conflict (project_id, type) do update set version = excluded.version, definition = excluded.definition', [projectId, type, version, JSON.stringify(next)]);
      await emit(tx, { projectId, kind: 'schema_updated', actorId: me.memberId, channel: ctx.channel, changes: [{ path: type, from: old?.version ?? null, to: version }] });
      return { type, version, ...next };
    });
  }
  /** Навыки пресета имеют устойчивый внешний ID, поэтому повторная установка не создаёт копий. */
  installSkills(ctx: Ctx, projectId: string) {
    return write(this.db, ctx, projectId, async (tx, me) => {
      const [p] = await tx.query<{ preset: string | null }>('select preset from projects where id = $1', [projectId]);
      for (const s of preset(p.preset).skills) {
        const [known] = await tx.query(`select 1 from sources where project_id = $1 and source = 'Пресет ОСП' and external_id = $2`, [projectId, s.key]);
        if (!known) await this.create(tx, 'system', projectId, me, { type: 'skill', title: s.title, fields: s.fields, sources: [{ source: 'Пресет ОСП', externalId: s.key, fetchedAt: new Date().toISOString() }] });
      }
    });
  }

  // ---------- Дельта и история ----------
  /** Около 30 знаков: модель переписывает курсор посимвольно и в длинном ошибается. Хеш ловит опечатку и чужой проект, участника или фильтр. */
  #cursor(projectId: string, me: Member, filters: Filters, seq: number, at = Date.now()) {
    const head = `${seq}.${at.toString(36)}`;
    return `${head}.${digest([projectId, me.memberId, filters, head]).slice(0, 12)}`;
  }

  async sync(ctx: Ctx, projectId: string, cursor: string, filters: Filters = {}, limit = LIMITS.list) {
    const me = await requireMember(this.db, ctx, projectId);
    if (filters.relatedTo) throw invalid('Для sync доступны фильтры types, ids, assigneeId и status.', 'filters.relatedTo');
    const expired = () => new Fault(410, 'CURSOR_EXPIRED', 'Курсор устарел. Повторите manifest и начальную выборку query list, затем продолжайте с нового курсора.');
    if (cursor.startsWith('eyJ')) throw expired(); // прежний длинный формат: вкладка, открытая до обновления, сама перечитает проект
    const [s, t] = cursor.split('.'), since = Number(s), at = parseInt(t, 36);
    if (!/^\d{1,10}$/.test(s) || this.#cursor(projectId, me, filters, since, at) !== cursor) throw invalid('Курсор не подходит: он скопирован с ошибкой либо получен для другого проекта или фильтра. Повторите с точной копией последнего курсора и тем же фильтром. Если его нет, сделайте новую выборку query list и возьмите из неё syncCursor.', 'cursor');
    const [{ seq: head }] = await this.db.query<{ seq: number }>('select seq from projects where id = $1', [projectId]);
    if (at < Date.now() - LIMITS.cursorDays * 86_400_000 || since > head) throw expired();
    const rows = await this.db.query(`select e.*, o.type, o.title, o.created_at as object_created, now_.snapshot as after, prev.snapshot as before from events e
      join objects o on o.id = e.object_id
      left join revisions now_ on now_.object_id = e.object_id and now_.version = e.version
      left join revisions prev on prev.object_id = e.object_id and prev.version = e.version - 1
      where e.project_id = $1 and e.seq > $2 and e.seq <= $3 order by e.seq limit $4`, [projectId, since, head, limit + 1]);
    const page = rows.slice(0, limit), hasMore = rows.length > limit;
    const changes = page.flatMap(e => {
      const was = matches(filters, e.object_id, e.type, e.kind === 'created' ? null : e.before), is = matches(filters, e.object_id, e.type, e.kind === 'deleted' ? null : e.after);
      if (!was && !is) return []; // вне выборки, но курсор всё равно продвигается
      const kind = e.kind === 'created' ? 'created' : e.kind === 'deleted' ? 'deleted' : !was ? 'added' : !is ? 'removed' : 'updated';
      const row = { ...e.after, id: e.object_id, project_id: projectId, type: e.type, version: e.version, updated_at: e.created_at, updated_by: e.actor_id } as Row;
      return [{ eventId: e.id, objectId: e.object_id, type: e.type, kind, version: e.version, actorId: e.actor_id, channel: e.channel, at: iso(e.created_at),
        ...(kind === 'created' || kind === 'added' ? { object: card(row) } : kind === 'updated' ? { patch: patchOf(e.changes) } : {}) }];
    });
    return { changes, nextCursor: this.#cursor(projectId, me, filters, hasMore ? page.at(-1)!.seq : head), hasMore };
  }
  async activity(ctx: Ctx, projectId: string, cursor?: string, objectId?: string, limit = LIMITS.list) {
    await requireMember(this.db, ctx, projectId);
    const before = cursor ? decode<number>(cursor) : 2 ** 31 - 1;
    if (!Number.isSafeInteger(before)) throw invalid('Некорректный курсор.', 'cursor');
    const params: unknown[] = [projectId, before, limit + 1];
    const rows = await this.db.query(`select e.*, u.name, o.type, o.title, o.deleted_at from events e join memberships m on m.id = e.actor_id join users u on u.id = m.user_id
      left join objects o on o.id = e.object_id where e.project_id = $1 and e.seq < $2${objectId ? ` and e.object_id = $${params.push(uuid(objectId))}` : ''} order by e.seq desc limit $3`, params);
    const defs = Object.fromEntries((await this.db.query<{ type: string; definition: TypeDef }>('select type, definition from schemas where project_id = $1', [projectId])).map(s => [s.type, s.definition]));
    const people = Object.fromEntries((await this.db.query('select m.id, u.name from memberships m join users u on u.id = m.user_id where m.project_id = $1', [projectId])).map(m => [m.id, m.name]));
    const linked = rows.flatMap(e => (e.changes as Change[]).filter(c => c.path.startsWith('links.')).map(c => c.to ?? c.from));
    const titles = Object.fromEntries((await this.db.query('select id, title from objects where project_id = $1 and id = any($2::uuid[])', [projectId, linked])).map(o => [o.id, o.title]));
    const short = (v: unknown) => typeof v === 'string' && v.length > 200 ? `${v.slice(0, 200)}…` : v ?? null;
    const page = rows.slice(0, limit);
    return {
      items: page.map(e => ({ eventId: e.id, at: iso(e.created_at), kind: e.kind, channel: e.channel, actor: { memberId: e.actor_id, displayName: e.name },
        summary: describe(e, defs[e.type], people, titles), object: e.object_id ? { id: e.object_id, type: e.type, title: e.title, deleted: !!e.deleted_at } : null,
        changes: (e.changes as Change[]).map(c => ({ path: c.path, from: short(c.from), to: short(c.to) })) })),
      nextCursor: rows.length > limit ? encode(page.at(-1)!.seq) : null,
    };
  }
}
const conflict = (currentVersion: number, conflicts: unknown[], objectId?: string) =>
  new Fault(409, 'VERSION_CONFLICT', 'Эти поля уже изменены. Сравните значения, решите, какое оставить, и повторите с новой baseVersion и новым requestId.', { currentVersion, conflicts, ...(objectId ? { objectId } : {}) });

function patchOf(changes: Change[]) {
  const patch: Record<string, any> = {}, omitted: string[] = [];
  for (const c of changes) {
    const [group, ...rest] = c.path.split('.'), key = rest.join('.');
    if (typeof c.to === 'string' && c.to.length > 2000) { omitted.push(c.path); continue; }
    if (group === 'title') patch.title = c.to;
    else if (group === 'links') ((patch.links ??= {})[c.to ? 'added' : 'removed'] ??= []).push({ relation: key, toId: c.to ?? c.from });
    else (patch[group] ??= {})[key] = c.to;
  }
  return omitted.length ? { ...patch, omitted } : patch; // длинный текст запрашивается по ID
}
function describe(e: Record<string, any>, def: TypeDef | undefined, people: Record<string, string>, titles: Record<string, string>) {
  if (e.kind === 'member_joined') return 'Вступление в проект';
  if (e.kind === 'member_removed') return `Доступ отозван: ${e.changes[0]?.from}`;
  if (e.kind === 'schema_updated') return `Тип «${e.changes[0]?.path}» расширен`;
  if (e.kind === 'created') return `Создано: ${def?.label.toLowerCase() ?? e.type}`;
  if (e.kind === 'deleted') return 'Удалено';
  return (e.changes as Change[]).map(c => {
    const [group, ...rest] = c.path.split('.'), key = rest.join('.'), f = def?.fields[key];
    if (group === 'routing') return String(c.to).slice(0, 250);
    if (group === 'title') return `Название: «${c.from}» → «${c.to}»`;
    if (group === 'links') return `${c.to ? 'Связь' : 'Связь убрана'}: ${def?.relations[key]?.label ?? key} → ${titles[String(c.to ?? c.from)] ?? 'объект'}`;
    if (group === 'sources') return c.to === 'ok' ? `Источник «${key}» снова подтверждён` : `Источник «${key}» недоступен`;
    if (!f || f.type === 'markdown') return `Изменено: ${f?.label ?? key}`;
    const show = (v: unknown) => v === null ? '—' : f.type === 'member' ? people[String(v)] ?? 'участник' : f.options?.find(o => o.value === v)?.label ?? String(v).slice(0, 80);
    return `${f.label}: ${show(c.from)} → ${show(c.to)}`;
  }).join('; ');
}
