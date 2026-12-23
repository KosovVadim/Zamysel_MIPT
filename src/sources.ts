// Импорт выгрузки внешнего источника. Читает готовый файл: рабочий адрес MCP с программами ОСП пока не задан.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Ctx } from './access.ts';
import type { App } from './app.ts';
import { operation } from './contract.ts';

export const exportFile = z.strictObject({ source: z.string().min(1).max(120), fetchedAt: z.iso.datetime({ offset: true }),
  items: z.array(z.strictObject({ externalId: z.string().min(1).max(300), type: z.string(), title: z.string(), url: z.string().optional(), revision: z.string().optional(), fields: z.record(z.string(), z.any()) })).max(5000) });

/** Сбой источника не стирает данные: объекты остаются с последней удачной версией и пометкой «не проверено». */
export async function importSource(app: App, ctx: Ctx, projectId: string, source: string, load: () => Promise<unknown>) {
  let data: z.infer<typeof exportFile>;
  try {
    data = exportFile.parse(await load());
    if (data.source !== source) throw new Error(`в файле указан источник «${data.source}»`);
  } catch (e) {
    const reason = `Источник недоступен: ${e instanceof z.ZodError ? 'неверный формат выгрузки' : (e as Error).message}`.slice(0, 300);
    const known = await app.db.query<{ object_id: string }>('select distinct s.object_id from sources s join objects o on o.id = s.object_id where s.project_id = $1 and s.source = $2 and o.deleted_at is null', [projectId, source]);
    for (const k of known) await app.graph.mutate(ctx, projectId, [{ requestId: randomUUID(), op: 'source_check', objectId: k.object_id, source, ok: false, reason }], 'import');
    return { ok: false as const, reason, unverified: known.length };
  }
  const results = [];
  for (const i of data.items) results.push(...(await app.graph.mutate(ctx, projectId, [operation.parse({ requestId: randomUUID(), op: 'create',
    object: { type: i.type, title: i.title, fields: i.fields, sources: [{ source, externalId: i.externalId, url: i.url, revision: i.revision, fetchedAt: data.fetchedAt }] } })], 'import')).results.map(r => ({ externalId: i.externalId, ...r })));
  return { ok: true as const, results };
}
