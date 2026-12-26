import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { resetDemo, seedDemo } from '../demo/seed.ts';
import { createApp } from '../src/app.ts';
import { migrate, openDatabase } from '../src/db.ts';
import { testDatabase } from './helpers.ts';

test('A01: повторное наполнение без дублей, сброс не трогает обычные данные', async () => {
  const { url, drop } = await testDatabase(), dir = await mkdtemp(join(tmpdir(), 'zamysel-')), db = await openDatabase({ url });
  try {
    assert.ok((await migrate(db)).length > 0); assert.deepEqual(await migrate(db), [], 'повторная миграция ничего не делает');
    const app = await createApp({ db, publicUrl: 'http://test.local', secret: 'k', filesDir: join(dir, 'files'), embedder: null });
    const count = async () => (await db.query(`select (select count(*)::int from users) u, (select count(*)::int from projects) p, (select count(*)::int from objects) o, (select count(*)::int from memberships) m, (select count(*)::int from events) e`))[0];
    const first = await seedDemo(app, dir), one = await count(), accounts = await readFile(first.accountsFile, 'utf8');
    const kinds = Object.fromEntries((await db.query<{ type: string; n: number }>('select type, count(*)::int as n from objects where project_id = $1 group by type', [first.projectId])).map(r => [r.type, r.n]));
    assert.deepEqual(kinds, { expert: 3, file: 1, node: 3, shared_context: 1, note: 1, program: 2, skill: 2, startup: 2, task: 4 });
    assert.equal(new Set((await db.query(`select fields->>'status' as s from objects where type = 'task' and project_id = $1`, [first.projectId])).map(r => r.s)).size, 4, 'задачи всех статусов');
    // Правка пользователя переживает повторное наполнение.
    const [t] = (await app.graph.list(first.ctx.anna, { mode: 'list', projectId: first.projectId, view: 'tasks' })).items;
    await app.graph.mutate(first.ctx.anna, first.projectId, [{ requestId: 'edit', op: 'patch', objectId: t.id, baseVersion: t.version, patch: { title: 'Переименовано' } }], 't');
    const again = await seedDemo(app, dir), two = await count();
    assert.deepEqual([again.projectId, two], [first.projectId, { ...one, e: one.e + 1 }]); assert.equal(await readFile(first.accountsFile, 'utf8'), accounts);
    assert.equal((await app.graph.get(first.ctx.anna, first.projectId, t.id)).title, 'Переименовано');

    const real = { userId: (await app.access.createUser({ login: 'real', name: 'Настоящий', password: 'длинный-пароль' })).id, channel: 'web' as const }, mine = await app.createProject(real, { name: 'Рабочий', requestId: '1' });
    assert.equal(await resetDemo(app), 2);
    assert.deepEqual((await app.access.listProjects(real.userId)).items.map(p => p.id), [mine.id]);
    const fresh = await seedDemo(app, dir); assert.equal(fresh.ctx.anna.userId, first.ctx.anna.userId, 'подключённый ассистент не отваливается после сброса');
    assert.notEqual((await app.graph.list(fresh.ctx.anna, { mode: 'list', projectId: fresh.projectId, view: 'tasks' })).items[0].title, 'Переименовано');
    await app.files.stop();
  } finally { await db.close(); await drop(); await rm(dir, { recursive: true, force: true }); }
});

test('production не запускается без обязательных настроек и не принимает демоданные', () => {
  const run = (args: string[], env: Record<string, string>) => spawnSync(process.execPath, args, { env: { PATH: process.env.PATH!, ZAMYSEL_MODE: 'production', EMBEDDINGS: 'off', ...env }, encoding: 'utf8' });
  const full = { DATABASE_URL: 'postgres://127.0.0.1:1/none', APP_SECRET: 'x'.repeat(32), PUBLIC_URL: 'https://example.org', FILES_DIR: tmpdir() };
  for (const [env, message] of [[{}, /задайте DATABASE_URL/], [{ ...full, APP_SECRET: 'коротко' }, /не короче 32/], [{ ...full, PUBLIC_URL: 'http://example.org' }, /https/]] as const) {
    const r = run(['src/server.ts'], env); assert.notEqual(r.status, 0); assert.match(r.stderr, message);
  }
  const r = run(['scripts/cli.ts', 'demo'], full); assert.notEqual(r.status, 0); assert.match(r.stderr, /запрещены/);
});
