// Приватные файлы: короткоживущая ссылка → байты → проверка → извлечение текста. Плюс очередь индексации.
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { iso, requireMember, secret, sha, uuid, write, type Ctx } from './access.ts';
import { Fault, LIMITS, notFound } from './contract.ts';
import type { Database, Sql } from './db.ts';
import type { Embedder } from './embeddings.ts';
import { extract, MAX_PAGES, MAX_TEXT, NO_TEXT, TOO_LONG } from './extract.ts';
import { typeDef, type Graph, type Row } from './graph.ts';
import { indexText } from './index-text.ts';

const TYPES: Record<string, string> = { 'text/plain': 'text', 'text/markdown': 'text', 'application/pdf': 'pdf' };
const TTL_MIN = 10, MAX_ATTEMPTS = 5;
const EXPLAIN: Record<string, string> = {
  [NO_TEXT]: 'В файле нет текстового слоя, поэтому поиск по содержимому недоступен. Сам файл можно скачать.',
  [TOO_LONG]: `Текст не извлечён: в файле больше ${MAX_PAGES} страниц, больше ${MAX_TEXT / 1e6} млн символов или слишком сложная вёрстка. Разделите файл на части.`,
  UNREADABLE: 'Не удалось прочитать файл. Проверьте, что он не повреждён и не защищён паролем.',
};

export class Files {
  db: Database; graph: Graph; dir: string; origin: string; embedder: Embedder | null; log: (e: Record<string, unknown>) => void = () => {};
  #running: Promise<void> | null = null; #timer?: NodeJS.Timeout; #again = false; #stopped = false;
  constructor(o: { db: Database; graph: Graph; dir: string; origin: string; embedder: Embedder | null }) {
    this.db = o.db; this.graph = o.graph; this.dir = o.dir; this.origin = o.origin; this.embedder = o.embedder;
  }
  #path(key: string) { return join(this.dir, uuid(key)); } // ключ создаёт сервер, имя файла в путь не попадает

  // ---------- Загрузка и чтение ----------
  prepare(ctx: Ctx, projectId: string, input: { name: string; mime: string; size: number; requestId: string }, id: string = randomUUID()) {
    if (!TYPES[input.mime]) throw new Fault(422, 'UNSUPPORTED_TYPE', 'Поддерживаются текст, Markdown и PDF.', { path: 'mime' });
    return write(this.db, ctx, projectId, async tx => {
      const token = secret();
      await tx.query(`insert into transfers(id, project_id, user_id, token_hash, direction, object_key, name, mime, size, expires_at)
        values ($1,$2,$3,$4,'upload',$5,$6,$7,$8, now() + make_interval(mins => $9))`, [id, projectId, ctx.userId, sha(token), randomUUID(), input.name, input.mime, input.size, TTL_MIN]);
      const [t] = await tx.query('select expires_at from transfers where id = $1', [id]);
      return { uploadId: id, url: `${this.origin}/files/${token}`, expiresAt: iso(t.expires_at) };
    });
  }
  /** Ссылка сама по себе не даёт прав: членство её владельца проверяется при каждом обращении. */
  async transfer(token: string, method: string, body: ReadableStream<Uint8Array> | null) {
    const [t] = await this.db.query(`select t.* from transfers t join memberships m on m.project_id = t.project_id and m.user_id = t.user_id and m.removed_at is null
      left join objects o on o.id = t.object_id where t.token_hash = $1 and t.expires_at > now() and t.direction = $2 and (case when t.direction = 'upload' then t.object_id is null else o.deleted_at is null end)`,
      [sha(token), method === 'PUT' ? 'upload' : 'download']);
    if (!t) throw expired();
    if (method !== 'PUT') return { name: t.name as string, mime: t.mime as string, size: t.size as number, body: Readable.toWeb(createReadStream(this.#path(t.object_key))) as ReadableStream<Uint8Array> };
    if (!body) throw new Fault(422, 'VALIDATION', 'Передайте байты файла в теле PUT.');
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const part = `${this.#path(t.object_key)}.${randomUUID()}`;
    let got = 0;
    try {
      await pipeline(Readable.fromWeb(body as any), async function* (source) {
        for await (const chunk of source) { got += chunk.length; if (got > t.size) throw new Fault(413, 'TOO_LARGE', 'Файл больше заявленного размера.'); yield chunk; }
      }, createWriteStream(part, { mode: 0o600, flags: 'wx' }));
      if (got !== t.size) throw new Fault(422, 'SIZE_MISMATCH', 'Размер файла не совпадает с заявленным.', { expected: t.size, received: got });
      await this.db.transaction(async tx => {
        const [open] = await tx.query('select id from transfers where id = $1 and object_id is null for update', [t.id]);
        if (!open) throw expired();
        await rename(part, this.#path(t.object_key));
      });
    } catch (e) { await rm(part, { force: true }); throw e; }
    return null;
  }
  async complete(ctx: Ctx, projectId: string, input: { uploadId: string; requestId: string }, authorize?: (tx:Sql)=>Promise<void>) {
    const fileId = await write(this.db, ctx, projectId, async (tx, me) => {
      await authorize?.(tx);
      // Строка загрузки заблокирована до конца проверки, поэтому PUT не подменит уже проверенные байты.
      const [t] = await tx.query(`select * from transfers where id = $1 and project_id = $2 and user_id = $3 and direction = 'upload' for update`, [uuid(input.uploadId), projectId, ctx.userId]);
      if (!t) throw notFound('Загрузка не найдена.');
      if (t.object_id) return t.object_id as string;
      const bytes = await readFile(this.#path(t.object_key)).catch(() => { throw new Fault(422, 'NOT_UPLOADED', 'Сначала передайте байты по ссылке методом PUT.'); });
      if (!realType(bytes, TYPES[t.mime])) {
        await rm(this.#path(t.object_key), { force: true });
        throw new Fault(422, 'TYPE_MISMATCH', 'Содержимое файла не соответствует заявленному типу.');
      }
      const { objectId } = await this.graph.create(tx, ctx.channel, projectId, me, { type: 'file', title: t.name, fields: { mime: t.mime, size: t.size } }, true);
      await tx.query(`insert into attachments(object_id, object_key, mime, size, sha256, status) values ($1,$2,$3,$4,$5,'pending')`, [objectId, t.object_key, t.mime, t.size, sha(bytes)]);
      await tx.query('update transfers set object_id = $2 where id = $1', [t.id, objectId]);
      await tx.query(`insert into outbox(object_id, kind, text_version) values ($1,'extract',1)`, [objectId]);
      return objectId;
    });
    this.kick();
    const [f] = await this.db.query('select status from attachments where object_id = $1', [fileId]);
    return { fileId, status: f.status };
  }
  /** Текст одним вызовом: у агентов в ChatGPT и claude.ai нет сети, чтобы передать байты по ссылке. Повтор requestId вернёт тот же файл. */
  async upload(ctx: Ctx, projectId: string, input: { name: string; mime: string; text: string; requestId: string }, authorize?: (tx:Sql)=>Promise<void>) {
    if (TYPES[input.mime] !== 'text') throw new Fault(422, 'UNSUPPORTED_TYPE', 'Текстом передаются text/plain и text/markdown. Для PDF используйте prepare.', { path: 'mime' });
    return this.uploadBytes(ctx,projectId,input,Buffer.from(input.text),authorize);
  }
  async uploadBytes(ctx:Ctx,projectId:string,input:{name:string;mime:string;requestId:string},bytes:Buffer<ArrayBuffer>,authorize?:(tx:Sql)=>Promise<void>) {
    if (!Object.hasOwn(TYPES,input.mime) || !bytes.length || bytes.length>LIMITS.fileBytes)
      throw new Fault(422,'VALIDATION','Проверьте размер и формат файла.');
    await requireMember(this.db, ctx, projectId);
    const h = createHash('sha256').update(JSON.stringify(['upload', ctx.userId, projectId, input.requestId])).digest('hex');
    const uploadId = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
    const [done] = await this.db.query(`select t.name, t.mime, t.object_id, a.sha256 from transfers t left join attachments a on a.object_id = t.object_id where t.id = $1`, [uploadId]);
    if (done?.object_id) {
      if (done.name !== input.name || done.mime !== input.mime || done.sha256 !== sha(bytes)) throw new Fault(409, 'IDEMPOTENCY_MISMATCH', 'Этот requestId уже использован для другого файла. Возьмите новый.');
    } else {
      if (done) await this.db.query('delete from transfers where id = $1 and object_id is null', [uploadId]); // прошлая попытка оборвалась до сохранения
      const { url } = await this.prepare(ctx, projectId, { ...input, size: bytes.length }, uploadId);
      await this.transfer(url.slice(url.lastIndexOf('/') + 1), 'PUT', new Blob([bytes]).stream());
    }
    return this.complete(ctx, projectId, { uploadId, requestId: input.requestId }, authorize);
  }
  async read(ctx: Ctx, projectId: string, id: string, page?: number, download = false) {
    await requireMember(this.db, ctx, projectId);
    const [f] = await this.db.query(`select o.id, o.title, o.version, a.* from objects o join attachments a on a.object_id = o.id where o.id = $1 and o.project_id = $2 and o.deleted_at is null`, [uuid(id), projectId]);
    if (!f) throw notFound('Файл не найден или недоступен.');
    const pages = f.pages as string[] | null;
    if (page && pages && page > pages.length) throw new Fault(422, 'VALIDATION', `В файле ${pages.length} стр.`, { path: 'page' });
    let downloadUrl: string | undefined;
    if (download) {
      const token = secret();
      await this.db.query(`delete from transfers where direction = 'download' and expires_at < now()`);
      await this.db.query(`insert into transfers(id, project_id, user_id, token_hash, direction, object_id, object_key, name, mime, size, expires_at) values ($1,$2,$3,$4,'download',$5,$6,$7,$8,$9, now() + make_interval(mins => $10))`,
        [randomUUID(), projectId, ctx.userId, sha(token), id, f.object_key, f.title, f.mime, f.size, TTL_MIN]);
      downloadUrl = `${this.origin}/files/${token}`;
    }
    const at = pages ? page ?? 1 : null;
    return { id: f.id as string, title: f.title as string, version: f.version as number, mime: f.mime, size: f.size, status: f.status, reason: f.reason, pageCount: pages?.length ?? null,
      page: at, text: at ? pages![at - 1] : null, nextPage: at && at < pages!.length ? at + 1 : null, explanation: f.reason ? EXPLAIN[f.reason] ?? 'Обработка не удалась. Её можно повторить.' : null,
      ...(downloadUrl ? { downloadUrl } : {}) };
  }
  async retry(ctx: Ctx, projectId: string, id: string) {
    await write(this.db, ctx, projectId, async tx => {
      const [a] = await tx.query(`update attachments a set status = 'pending', reason = null from objects o where o.id = a.object_id and o.id = $1 and o.project_id = $2 and o.deleted_at is null and a.status = 'failed' returning a.object_id`, [uuid(id), projectId]);
      if (!a) throw notFound('Нет файла с неудачной обработкой.');
      await tx.query(`insert into outbox(object_id, kind, text_version) values ($1,'extract',1) on conflict (object_id, kind) do update set status = 'pending', attempts = 0, next_at = now(), error = null`, [id]);
    });
    this.kick();
    return { ok: true as const };
  }

  /** Только для сброса демонабора: обычное удаление объекта сохраняет файл вместе с историей. */
  async removeBytes(keys: string[]) { for (const key of keys) await rm(this.#path(key), { force: true }); }

  // ---------- Очередь ----------
  start() { this.#timer = setInterval(() => this.kick(), 15_000); this.#timer.unref(); this.kick(); }
  async stop() { this.#stopped = true; clearInterval(this.#timer); await this.#running; }
  kick() {
    if (this.#stopped) return;
    if (this.#running) { this.#again = true; return; }
    this.#running = this.#drain().catch(e => this.log({ level: 'error', op: 'indexer', error: (e as Error).message })).finally(() => { this.#running = null; if (this.#again) { this.#again = false; this.kick(); } });
  }
  /** Дождаться пустой очереди: нужно тестам, наполнению и CLI. */
  async idle() { this.kick(); while (this.#running) await this.#running; }
  /** Брошенные загрузки: через час после истечения ссылки удаляются и строка, и байты, в том числе недописанные. */
  async #purge() {
    const dead = await this.db.query<{ object_key: string }>(`delete from transfers where direction = 'upload' and object_id is null and expires_at < now() - interval '1 hour' returning object_key`);
    if (dead.length) for (const name of await readdir(this.dir).catch(() => [])) if (dead.some(d => name.startsWith(d.object_key))) await rm(join(this.dir, name), { force: true });
  }
  async #drain() {
    await this.#purge();
    while (!this.#stopped) {
      const [job] = await this.db.query(`update outbox set status = 'processing', attempts = attempts + 1, next_at = now() + interval '5 minutes' where (object_id, kind) in (
        select object_id, kind from outbox where status <> 'failed' and next_at <= now() ${this.embedder ? '' : `and kind = 'extract'`} order by kind desc, next_at limit 1 for update skip locked) returning *`);
      if (!job) return;
      const started = performance.now();
      try {
        if (job.attempts > MAX_ATTEMPTS) throw new Error('Обработка несколько раз обрывала процесс'); // иначе такая задача роняла бы сервер после каждого запуска
        if (job.kind === 'extract') await this.#extract(job.object_id); else await this.#embed(job.object_id, job.text_version);
        // Удаляется только обработанная редакция: более новая задача с тем же объектом остаётся в очереди.
        await this.db.query(`delete from outbox where object_id = $1 and kind = $2 and text_version = $3 and status = 'processing'`, [job.object_id, job.kind, job.text_version]);
        this.log({ op: `index.${job.kind}`, ms: Math.round(performance.now() - started), lagMs: Date.now() - new Date(job.created_at).getTime() });
      } catch (e) {
        const failed = job.attempts >= MAX_ATTEMPTS;
        await this.db.query(`update outbox set status = $4, error = $5, next_at = now() + make_interval(secs => $6) where object_id = $1 and kind = $2 and text_version = $3`,
          [job.object_id, job.kind, job.text_version, failed ? 'failed' : 'pending', (e as Error).message.slice(0, 300), 2 ** job.attempts]);
        if (failed && job.kind === 'extract') await this.db.query(`update attachments set status = 'failed', reason = 'PROCESSING_ERROR' where object_id = $1`, [job.object_id]);
        this.log({ level: 'error', op: `index.${job.kind}`, attempts: job.attempts, error: (e as Error).message });
      }
    }
  }
  async #embed(objectId: string, textVersion: number) {
    const chunks = await this.db.query<{ id: string; title: string; section: string | null; text: string }>(`select c.id, o.title, c.section, c.text from chunks c join objects o on o.id = c.object_id
      where c.object_id = $1 and c.text_version = $2 and c.model is distinct from $3 order by c.position`, [objectId, textVersion, this.embedder!.model]);
    // По одному фрагменту: модель занимает основной поток, и пачка из 16 останавливала бы сервер на полсекунды без выигрыша в скорости.
    for (const c of chunks) {
      const [vector] = await this.embedder!.embed([`${c.title}. ${c.text}`], 'passage');
      // Если текст успел измениться, этого фрагмента уже нет и запись никого не затронет.
      await this.db.query('update chunks set embedding = $2::real[], model = $3 where id = $1', [c.id, vector, this.embedder!.model]);
    }
  }
  async #extract(objectId: string) {
    const [a] = await this.db.query(`update attachments set status = 'processing' where object_id = $1 returning *`, [objectId]);
    if (!a) return;
    const { pages, reason } = await extract(await readFile(this.#path(a.object_key)), TYPES[a.mime]);
    await this.db.transaction(async tx => {
      const o = await lock(tx, objectId);
      await tx.query('update attachments set status = $2, reason = $3, pages = $4::jsonb where object_id = $1', [objectId, reason ? 'failed' : 'ready', reason, pages && JSON.stringify(pages)]);
      if (o && !o.deleted_at) await indexText(tx, o, await typeDef(tx, o.project_id, 'file'), true);
    });
  }
  /** Полная переиндексация из исходных объектов, например после смены модели. */
  async reindex() {
    for (const { id } of await this.db.query<{ id: string }>('select id from objects where deleted_at is null')) await this.db.transaction(async tx => {
      const o = await lock(tx, id);
      if (o && !o.deleted_at) await indexText(tx, o, await typeDef(tx, o.project_id, o.type), true);
    });
    await this.idle();
  }
}
/** Тот же порядок блокировок, что и у записи: сначала проект, потом объект. */
async function lock(tx: Sql, objectId: string) {
  await tx.query('select id from projects where id = (select project_id from objects where id = $1) for update', [objectId]);
  const [o] = await tx.query<Row>('select * from objects where id = $1 for update', [objectId]);
  return o as Row | undefined;
}
const expired = () => new Fault(410, 'LINK_EXPIRED', 'Ссылка на файл истекла или доступ отозван. Запросите новую.');
function realType(bytes: Buffer, kind: string) {
  if (kind === 'pdf') return bytes.subarray(0, 1024).includes('%PDF-');
  try { return !new TextDecoder('utf-8', { fatal: true }).decode(bytes).includes('\0'); } catch { return false; }
}
