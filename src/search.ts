// Гибридный поиск: точное совпадение + слова (tsvector) + смысл (векторы), объединённые Reciprocal Rank Fusion.
import { iso, isUuid, requireMember, type Ctx } from './access.ts';
import { Fault, LIMITS, type QueryRequest } from './contract.ts';
import type { Database } from './db.ts';
import type { Embedder } from './embeddings.ts';
import { decode, filterSql } from './graph.ts';

const RRF = 60, POOL = 50;
/** Для e5-small близость вопросов без ответа на демонаборе ≤ 0,795, с ответом ≥ 0,805. Порог зависит от модели и проверяется тестом качества. */
const WEAK = 0.8;
type Hit = { chunk: string; object: string; score: number; match: Set<'exact' | 'words' | 'meaning'> };

export class Search {
  db: Database; embedder: Embedder | null;
  // ponytail: полный перебор векторов в памяти. На 20 000 фрагментов p50 34 мс, p95 122 мс, первый запрос после запуска 1,6 с; дальше нужен pgvector с HNSW.
  #vectors = new Map<string, Float32Array>();
  constructor(db: Database, embedder: Embedder | null) { this.db = db; this.embedder = embedder; }

  async search(ctx: Ctx, q: QueryRequest) {
    if (!q.text) throw new Fault(422, 'VALIDATION', 'Для поиска нужен text.', { path: 'text' });
    if (q.view || q.sort) throw new Fault(422, 'VALIDATION', 'view и sort работают только в mode=list.', { path: q.view ? 'view' : 'sort' });
    if (q.projectId) await requireMember(this.db, ctx, q.projectId);
    const offset = q.cursor ? Number(decode<{ o: number }>(q.cursor).o) : 0;
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Fault(422, 'VALIDATION', 'Некорректный курсор.', { path: 'cursor' });
    // Одна и та же граница доступа во всех ветках: действующее членство, живой объект, фрагмент текущей редакции.
    const params: unknown[] = [ctx.userId];
    let scope = `from chunks c join objects o on o.id = c.object_id and o.text_version = c.text_version and o.deleted_at is null
      join memberships m on m.project_id = o.project_id and m.user_id = $1 and m.removed_at is null where true`;
    if (q.projectId) scope += ` and o.project_id = $${params.push(q.projectId)}`;
    scope += filterSql(q.filters ?? {}, params);
    if (!q.filters?.types && !q.filters?.ids) scope += ` and o.type <> 'skill'`; // навыки агент видит в manifest, ответом они не являются
    const hits = new Map<string, Hit>();
    const add = (chunk: string, object: string, score: number, why: 'exact' | 'words' | 'meaning') => {
      const h = hits.get(chunk) ?? { chunk, object, score: 0, match: new Set() };
      h.score += score; h.match.add(why); hits.set(chunk, h);
    };
    const exact = await this.db.query(`select distinct on (o.id) c.id, o.id as object ${scope} and (lower(o.title) = lower($${params.length + 1})${isUuid(q.text) ? ` or o.id = $${params.length + 1}::uuid` : ''})
      order by o.id, c.position limit 20`, [...params, q.text]);
    for (const r of exact) add(r.id, r.object, 1, 'exact');

    const lexemes = (await this.db.query<{ l: string }>(`select unnest(tsvector_to_array(to_tsvector('russian', $1))) as l`, [q.text])).map(r => r.l);
    if (lexemes.length) {
      const words = await this.db.query(`select * from (select c.id, o.id as object, c.tsv,
        (select count(*)::int from unnest($${params.length + 1}::text[]) l where l = any(tsvector_to_array(c.tsv))) as n ${scope}
        and c.tsv @@ (select string_agg(quote_literal(l), ' | ')::tsquery from unnest($${params.length + 1}::text[]) l)) x
        order by n desc, ts_rank(tsv, (select string_agg(quote_literal(l), ' | ')::tsquery from unnest($${params.length + 1}::text[]) l)) desc, id limit ${POOL}`, [...params, lexemes]);
      // Все слова вопроса весят больше одной лишь смысловой близости, а одно общее слово из длинного вопроса только мешает. Без векторов показываем и частичные совпадения.
      words.filter(r => !this.embedder || r.n * 2 >= lexemes.length).forEach((r, i) => add(r.id, r.object, 1.5 * (r.n / lexemes.length) / (RRF + i), 'words'));
    }
    let reason: string | undefined, top = 1;
    if (!this.embedder) reason = 'EMBEDDINGS_OFF: поиск по смыслу выключен, показаны совпадения по словам';
    else try {
      const [query] = await this.embedder.embed([q.text], 'query');
      const rows = await this.db.query<{ id: string; object: string }>(`select c.id, o.id as object ${scope} and c.model = $${params.length + 1}`, [...params, this.embedder.model]);
      await this.#load(rows.map(r => r.id));
      const near = rows.map(r => ({ ...r, sim: dot(query, this.#vectors.get(r.id)) })).sort((a, b) => b.sim - a.sim).slice(0, POOL);
      top = near[0]?.sim ?? 0;
      near.forEach((r, i) => add(r.id, r.object, 1 / (RRF + i), 'meaning'));
    } catch (e) {
      console.error(JSON.stringify({ level: 'error', op: 'embed_query', error: (e as Error).message }));
      reason = 'EMBEDDINGS_FAILED: векторы временно недоступны, показаны совпадения по словам';
    }
    // Один объект — один результат с лучшим фрагментом.
    const best = new Map<string, Hit>();
    for (const h of [...hits.values()].sort((a, b) => b.score - a.score || a.chunk.localeCompare(b.chunk))) {
      const seen = best.get(h.object);
      if (seen) h.match.forEach(m => seen.match.add(m)); else best.set(h.object, h);
    }
    const weak = !reason && best.size > 0 && top < WEAK && ![...hits.values()].some(h => h.match.has('exact') || h.match.has('words'));
    const limit = q.limit ?? LIMITS.search, all = [...best.values()], page = all.slice(offset, offset + limit);
    const rows = page.length ? await this.db.query(`select c.id as chunk, c.section, c.page, c.text, o.id, o.project_id, o.type, o.title, o.version, o.updated_at, p.name as project,
        s.source, s.url, s.checked_at, s.status, o.fields->>'checkedOn' as manual from chunks c join objects o on o.id = c.object_id and o.text_version = c.text_version and o.deleted_at is null
        join projects p on p.id = o.project_id join memberships m on m.project_id = p.id and m.user_id = $2 and m.removed_at is null
        left join lateral (select * from sources s where s.object_id = o.id order by s.external_id is null, s.checked_at desc limit 1) s on true
        where c.id = any($1::uuid[])`, [page.map(h => h.chunk), ctx.userId]) : [];
    const byChunk = new Map(rows.map(r => [r.chunk, r]));
    const [{ n }] = await this.db.query<{ n: number }>(`select count(distinct o.id)::int as n ${scope} and c.model is distinct from $${params.length + 1}`, [...params, this.embedder?.model ?? '']);
    return {
      items: page.flatMap(h => { const r = byChunk.get(h.chunk); return r ? [{
        id: r.id, projectId: r.project_id, projectName: r.project, type: r.type, title: r.title, version: r.version, snippet: snippet(r.text, lexemes), match: [...h.match], updatedAt: iso(r.updated_at),
        source: { objectId: r.id, section: r.section, page: r.page, name: r.source ?? null, url: r.url ?? null, checkedAt: r.checked_at ? iso(r.checked_at) : r.manual ? iso(r.manual) : null, status: r.status ?? null },
      }] : []; }),
      nextCursor: all.length > offset + limit ? Buffer.from(JSON.stringify({ o: offset + limit })).toString('base64url') : null,
      degraded: !!reason, ...(reason ? { reason } : {}), ...(weak ? { weak } : {}), ...(this.embedder && n ? { indexing: n } : {}),
    };
  }
  async #load(ids: string[]) {
    if (this.#vectors.size > 100_000) this.#vectors.clear();
    const missing = ids.filter(id => !this.#vectors.has(id));
    for (let i = 0; i < missing.length; i += 1000) {
      for (const r of await this.db.query<{ id: string; embedding: number[] }>('select id, embedding from chunks where id = any($1::uuid[]) and embedding is not null', [missing.slice(i, i + 1000)])) this.#vectors.set(r.id, Float32Array.from(r.embedding));
    }
  }
}
const dot = (a: number[], b?: Float32Array) => { let s = 0; if (b) for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
function snippet(text: string, lexemes: string[]) {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= 320) return flat;
  const low = flat.toLowerCase(), at = Math.min(...lexemes.map(l => low.indexOf(l)).filter(i => i >= 0), flat.length);
  const from = at === flat.length ? 0 : Math.max(0, at - 80);
  return `${from ? '…' : ''}${flat.slice(from, from + 320)}${from + 320 < flat.length ? '…' : ''}`;
}
