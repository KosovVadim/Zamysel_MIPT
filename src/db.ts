import { PGlite } from '@electric-sql/pglite';
import { feed } from './most-feed.ts';
import { Client, Pool } from 'pg';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Fault } from './contract.ts';

export interface Sql { query<T = Record<string, any>>(sql: string, params?: unknown[]): Promise<T[]> }
export interface Database extends Sql {
  subscribe: ReturnType<typeof feed>;
  transaction<T>(fn: (sql: Sql) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

/** Класс 22 — недопустимые данные: символ с кодом 0, число вне диапазона. Это ошибка запроса, повтор её не исправит. */
const dataFault = (e: any): never => { throw String(e?.code).startsWith('22') ? new Fault(422, 'VALIDATION', 'В запросе недопустимое значение. Уберите символы с кодом 0 и проверьте числа и курсор.') : e; };

/** Postgres по DATABASE_URL, иначе встроенный PGlite: тот же движок и тот же SQL, но один процесс. */
export async function openDatabase(options: { url?: string; dataDir?: string }): Promise<Database> {
  if (!options.url) {
    if (options.dataDir) await mkdir(options.dataDir, { recursive: true, mode: 0o700 });
    const db = new PGlite(options.dataDir ? join(options.dataDir, 'postgres') : undefined);
    await db.waitReady;
    return {
      subscribe: feed(async notify => { await db.listen('most_change', notify); }),
      query: async <T>(s: string, p: unknown[] = []) => (await db.query<T>(s, p as any[]).catch(dataFault)).rows,
      transaction: fn => db.transaction(tx => fn({ query: async <T>(s: string, p: unknown[] = []) => (await tx.query<T>(s, p as any[]).catch(dataFault)).rows })),
      exec: async s => { await db.exec(s); },
      close: () => db.close(),
    };
  }
  const pool = new Pool({ connectionString: options.url, max: 10, connectionTimeoutMillis: 10_000 });
  pool.on('error', () => console.error(JSON.stringify({ level: 'error', op: 'db_idle_client' })));
  let listener: Client | undefined;
  return {
    subscribe: feed(async (notify, lost) => {
      const connection = new Client({ connectionString: options.url, connectionTimeoutMillis: 10000, keepAlive: true });
      listener = connection;
      const disconnected = () => {
        if (listener !== connection) return;
        listener = undefined;
        lost();
      };
      connection.on('error', disconnected).on('end', disconnected);
      connection.on('notification', message => { if (message.payload) notify(message.payload); });
      try {
        await connection.connect();
        await connection.query('LISTEN most_change');
      } catch (error) {
        await connection.end().catch(() => {});
        throw error;
      }
    }),
    query: async <T>(s: string, p: unknown[] = []) => (await pool.query(s, p).catch(dataFault)).rows as T[],
    transaction: async fn => {
      const client = await pool.connect();
      // Пул не слушает ошибки выданного соединения: без обработчика обрыв связи завершил бы процесс.
      let lost = false; const onError = () => { lost = true; };
      client.on('error', onError);
      try {
        await client.query('begin');
        const value = await fn({ query: async <T>(s: string, p: unknown[] = []) => (await client.query(s, p).catch(dataFault)).rows as T[] });
        await client.query('commit');
        return value;
      } catch (error) { await client.query('rollback').catch(onError); throw error; }
      finally { client.off('error', onError); client.release(lost); }
    },
    exec: async s => { await pool.query(s); },
    close: async () => { await listener?.end(); await pool.end(); },
  };
}

export async function migrate(db: Database): Promise<string[]> {
  await db.exec('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
  const done = new Set((await db.query<{ name: string }>('select name from schema_migrations')).map(r => r.name));
  const dir = join(import.meta.dirname, '..', 'migrations');
  const applied: string[] = [];
  for (const name of (await readdir(dir)).filter(n => n.endsWith('.sql')).sort()) {
    if (done.has(name)) continue;
    const sql = await readFile(join(dir, name), 'utf8');
    // Файл и отметка о нём применяются вместе либо не применяются совсем.
    await db.exec(`begin;\n${sql}\ninsert into schema_migrations(name) values ('${name}');\ncommit;`);
    applied.push(name);
  }
  return applied;
}
