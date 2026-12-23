// Текст объекта → фрагменты. Лексический индекс пишется в той же транзакции, векторы досчитывает очередь.
import { randomUUID } from 'node:crypto';
import { sha } from './access.ts';
import type { TypeDef } from './contract.ts';
import type { Sql } from './db.ts';

const SIZE = 1400, OVERLAP = 160; // ≈300–450 токенов русского текста
export type Fragment = { section: string | null; page: number | null; text: string };

export function split(text: string): string[] {
  const out: string[] = [];
  let rest = text.replace(/\r/g, '').trim();
  while (rest.length > SIZE) {
    const head = rest.slice(0, SIZE), at = Math.max(head.lastIndexOf('\n\n'), head.lastIndexOf('. ') + 1, head.lastIndexOf('\n'));
    const cut = at > SIZE / 2 ? at : Math.max(head.lastIndexOf(' '), SIZE / 2);
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(Math.max(1, cut - OVERLAP)).replace(/^\S{0,160}\s/, '').trim(); // без предела каждый фрагмент просматривал бы остаток текста целиком
  }
  return rest ? [...out, rest] : out;
}
/** Короткая карточка остаётся одним фрагментом, длинный Markdown делится по заголовкам. */
export function fragments(title: string, fields: Record<string, unknown>, def: TypeDef, pages: string[] | null): Fragment[] {
  const parts: Fragment[] = [];
  for (const [k, f] of Object.entries(def.fields)) {
    const v = fields[k];
    if (v === undefined || f.readOnly || ['member', 'date', 'datetime', 'number', 'boolean', 'url'].includes(f.type) || k === 'status') continue;
    const text = Array.isArray(v) ? v.join(', ') : String(v);
    if (f.type !== 'markdown') { parts.push({ section: f.label, page: null, text }); continue; }
    for (const block of text.split(/^(?=#{1,6} )/m)) {
      const heading = /^#{1,6} (.+)/.exec(block)?.[1].trim();
      if (block.trim()) parts.push({ section: heading ?? f.label, page: null, text: heading ? block.replace(/^#{1,6} .+\n?/, '') || heading : block });
    }
  }
  const total = parts.reduce((n, p) => n + p.text.length, 0);
  const own = total <= SIZE ? [{ section: parts.length === 1 ? parts[0].section : null, page: null, text: parts.map(p => parts.length === 1 ? p.text.trim() : `${p.section}: ${p.text.trim()}`).join('\n') || title }]
    : parts.flatMap(p => split(p.text).map(text => ({ ...p, text })));
  return [...own, ...(pages ?? []).flatMap((p, i) => split(p).map(text => ({ section: `Страница ${i + 1}`, page: i + 1, text })))];
}
export async function indexText(tx: Sql, o: { id: string; project_id: string; title: string; fields: Record<string, unknown>; version: number; text_hash: string }, def: TypeDef, force = false) {
  const [a] = await tx.query<{ pages: string[] | null }>('select pages from attachments where object_id = $1', [o.id]);
  const list = fragments(o.title, o.fields, def, a?.pages ?? null), hash = sha(JSON.stringify([o.title, list]));
  if (hash === o.text_hash && !force) return;
  await tx.query('update objects set text_version = $2, text_hash = $3 where id = $1', [o.id, o.version, hash]);
  await tx.query('delete from chunks where object_id = $1', [o.id]);
  for (const [i, f] of list.entries()) {
    await tx.query(`insert into chunks(id, project_id, object_id, text_version, position, section, page, text, tsv)
      values ($1,$2,$3,$4,$5,$6,$7,$8, setweight(to_tsvector('russian', $9), 'A') || to_tsvector('russian', $8))`,
      [randomUUID(), o.project_id, o.id, o.version, i, f.section, f.page, f.text, o.title]);
  }
  await tx.query(`insert into outbox(object_id, kind, text_version) values ($1,'embed',$2)
    on conflict (object_id, kind) do update set text_version = excluded.text_version, status = 'pending', attempts = 0, next_at = now(), created_at = now(), error = null`, [o.id, o.version]);
}
