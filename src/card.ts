import { iso } from './access.ts';

export type Row = { id: string; project_id: string; type: string; title: string; fields: Record<string, unknown>; schema_version: number; version: number;
  text_version: number; text_hash: string; created_at: Date; updated_at: Date; updated_by: string; deleted_at: Date | null };

/** Короткая карточка: длинный Markdown и длинные строки остаются за запросом по ID. */
const compact = (fields: Record<string, unknown>) => Object.fromEntries(Object.entries(fields)
  .map(([k, v]) => [k, typeof v === 'string' && v.length > 240 ? `${v.slice(0, 240)}…` : v]));
export const card = (o: Row) => ({ id: o.id, projectId: o.project_id, type: o.type, title: o.title, fields: compact(o.fields), version: o.version, updatedAt: iso(o.updated_at), updatedBy: o.updated_by });
