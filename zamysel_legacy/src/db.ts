import { databaseConnectionString, databaseTlsOptions } from './database-connection.js';
import { Pool, Client, type PoolClient } from 'pg';
import { resolve4, resolve6 } from 'node:dns/promises';
import { PGlite } from '@electric-sql/pglite';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export interface Sql {
  query<T = Record<string, any>>(sql: string, params?: any[]): Promise<T[]>;
}
export interface Database extends Sql {
  transaction<T>(fn: (sql: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  diagnostics?(): Promise<{ endpoint: string; ipv4: boolean; ipv6: boolean }>;
}

export async function openDatabase(mode: string, dataDir: string): Promise<Database> {
  if (mode === 'local') {
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    const db = new PGlite(resolve(dataDir, 'postgres'));
    // PGlite serializes transactions; wrapping explicitly keeps the same SQL and
    // transaction boundaries as production Postgres (no in-memory repository).
    return {
      query: async <T>(s: string, p: any[] = []) => (await db.query<T>(s, p)).rows,
      transaction: (fn) => db.transaction(async tx => fn({
        query: async <T>(s: string, p: any[] = []) => (await tx.query<T>(s, p)).rows,
      })),
      close: () => db.close(),
    };
  }
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const connectionString=databaseConnectionString(process.env.DATABASE_URL);
  const pool = new Pool({ connectionString,
    max: 3, idleTimeoutMillis: 10000, connectionTimeoutMillis: 10000,
    ssl: databaseTlsOptions(connectionString) });
  // Inspect the effective pg host (including query-string overrides), never its
  // credentials. Only endpoint category and IP-family availability leave here.
  const effectiveHost = (new Client(pool.options) as any).connectionParameters.host as string;
  const endpoint = /^db\.[a-z0-9]+\.supabase\.co$/.test(effectiveHost) ? 'supabase-direct'
    : /^aws-[a-z0-9-]+\.pooler\.supabase\.com$/.test(effectiveHost) ? 'supabase-pooler' : 'other';
  const diagnostics = async () => {
    const has = async (fn: () => Promise<string[]>) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { return await Promise.race([fn().then(rows => rows.length > 0).catch(() => false),
        new Promise<boolean>(resolve => { timer=setTimeout(() => resolve(false),2000); })]); }
      finally { clearTimeout(timer); }
    };
    const [ipv4,ipv6] = await Promise.all([has(() => resolve4(effectiveHost)),has(() => resolve6(effectiveHost))]);
    return {endpoint,ipv4,ipv6};
  };
  const sql = (client: Pool | PoolClient): Sql => ({
    query: async <T>(s: string, p: any[] = []) => (await client.query(s, p)).rows as T[],
  });
  return {
    ...sql(pool),
    diagnostics,
    transaction: async fn => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const value = await fn(sql(client));
        await client.query('COMMIT');
        return value;
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    },
    close: () => pool.end(),
  };
}

export async function migrate(db: Database, mode = 'local'): Promise<void> {
  const core = await readFile(new URL('../supabase/migrations/20261114160138_zamysel_core.sql', import.meta.url), 'utf8');
  // One transaction; migrations are an explicit CLI action, never on HTTP startup.
  await db.transaction(async tx => {
    // PGlite and pg prepared-query interfaces accept one statement at a time;
    // the function / DO blocks need a SQL-aware split.
    for (const statement of splitSql(core)) await tx.query(statement);
    const web = await readFile(new URL('../supabase/migrations/20261115185750_web_sessions.sql', import.meta.url), 'utf8');
    for (const statement of splitSql(web)) await tx.query(statement);
    const oauth=await readFile(new URL('../supabase/migrations/20261116164318_oauth.sql',import.meta.url),'utf8');
    for(const statement of splitSql(oauth))await tx.query(statement);
    const invitations=await readFile(new URL('../supabase/migrations/20261116170932_invitations.sql',import.meta.url),'utf8');
    for(const statement of splitSql(invitations))await tx.query(statement);
    const ownerTransfers = await readFile(new URL('../supabase/migrations/20261203185233_owner_mcp_transfers.sql',import.meta.url),'utf8');
    for (const statement of splitSql(ownerTransfers)) await tx.query(statement);
    const privateMail = await readFile(new URL('../supabase/migrations/20261204080934_private_agent_mail.sql', import.meta.url), 'utf8');
    for (const statement of splitSql(privateMail)) await tx.query(statement);
    if (mode === 'production') {
      const storage = await readFile(new URL('../supabase/migrations/20261114160147_zamysel_storage.sql', import.meta.url), 'utf8');
      for (const statement of splitSql(storage)) await tx.query(statement);
    }
  });
}

function splitSql(sql: string): string[] {
  return sql.split(/;(?=(?:[^$]*\$\$[^$]*\$\$)*[^$]*$)/).map(x => x.trim()).filter(Boolean);
}

