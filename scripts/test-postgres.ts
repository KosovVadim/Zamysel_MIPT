// Поднимает временный настоящий Postgres на свободном порту и прогоняет на нём те же тесты.
import EmbeddedPostgres from 'embedded-postgres';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = await new Promise<number>(done => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); }); });
const dir = await mkdtemp(join(tmpdir(), 'zamysel-pg-'));
const pg = new EmbeddedPostgres({ databaseDir: join(dir, 'data'), port, user: 'postgres', password: 'local-test', persistent: false,
  initdbFlags: ['--encoding=UTF8', '--locale-provider=builtin', '--builtin-locale=C.UTF-8', '--locale=C'], postgresFlags: ['-c', 'fsync=off'], onLog: () => {}, onError: () => {} });
let code = 1;
try {
  await pg.initialise(); await pg.start();
  const files = process.argv.slice(2);
  const child = spawn(process.execPath, ['--test', ...(files.length ? files : ['tests/*.test.ts'])], { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: `postgres://postgres:local-test@127.0.0.1:${port}/postgres` } });
  code = await new Promise<number>(done => child.on('exit', c => done(c ?? 1)));
} finally { await pg.stop(); await rm(dir, { recursive: true, force: true }); }
process.exit(code);
