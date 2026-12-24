// Каждый файл тестов получает свою пустую базу: PGlite в памяти или, при TEST_DATABASE_URL, отдельную базу настоящего Postgres.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Access, type Ctx } from '../src/access.ts';
import { operation, type Operation } from '../src/contract.ts';
import { migrate, openDatabase } from '../src/db.ts';
import type { Embedder } from '../src/embeddings.ts';
import { Files } from '../src/files.ts';
import { Graph, type OpFailure, type OpResult } from '../src/graph.ts';
import { Search } from '../src/search.ts';

export const realPostgres = !!process.env.TEST_DATABASE_URL;
export async function testDatabase() {
  const admin = process.env.TEST_DATABASE_URL;
  if (!admin) return { url: undefined, drop: async () => {} };
  const name = `t_${randomUUID().replaceAll('-', '')}`, root = await openDatabase({ url: admin });
  await root.exec(`create database ${name}`);
  await root.close();
  const url = new URL(admin); url.pathname = `/${name}`;
  return { url: url.href, drop: async () => { const r = await openDatabase({ url: admin }); await r.exec(`drop database ${name} with (force)`); await r.close(); } };
}
export async function setup(embedder: Embedder | null = null) {
  const { url, drop } = await testDatabase(), dir = await mkdtemp(join(tmpdir(), 'zamysel-'));
  const db = await openDatabase({ url });
  await migrate(db);
  const access = new Access(db, 'http://test.local', 'test-key'), graph = new Graph(db);
  const files = new Files({ db, graph, dir, origin: 'http://test.local', embedder }), search = new Search(db, embedder);
  const person = async (name: string): Promise<Ctx> => ({ userId: (await access.createUser({ login: `${name}-${randomUUID().slice(0, 8)}`, name, password: 'достаточно-длинный' })).id, channel: 'web' });
  const anna = await person('Анна'), boris = await person('Борис'), stranger = await person('Вера');
  const project = await access.createProject(anna, { name: 'ОСП', preset: 'osp', requestId: 'p1' });
  await graph.installSkills(anna, project.id);
  const token = async (id = randomUUID()) => new URL((await access.invite(anna, project.id, id)).url).hash.slice('#invite='.length);
  const { memberId: borisId } = await access.acceptInvite(boris, await token());
  const annaId = (await graph.manifest(anna, project.id)).selfMemberId;
  const mutate = async (ctx: Ctx, ...ops: (Record<string, unknown> & { op: string })[]) =>
    (await graph.mutate(ctx, project.id, ops.map(o => operation.parse({ requestId: randomUUID(), ...o }) as Operation), 'trace')).results;
  const ok = async (ctx: Ctx, op: Record<string, unknown> & { op: string }) => { const [r] = await mutate(ctx, op); assert.ok(r.ok, JSON.stringify(r)); return r as OpResult; };
  const fail = async (ctx: Ctx, op: Record<string, unknown> & { op: string }) => { const [r] = await mutate(ctx, op); assert.ok(!r.ok, 'ожидалась ошибка'); return r as OpFailure; };
  const create = (ctx: Ctx, type: string, title: string, fields = {}, more = {}) => ok(ctx, { op: 'create', object: { type, title, fields, ...more } });
  return { db, access, graph, files, search, person, anna, boris, stranger, annaId, borisId, projectId: project.id, token, mutate, ok, fail, create,
    close: async () => { await files.stop(); await db.close(); await drop(); await rm(dir, { recursive: true, force: true }); } };
}
export const code = (c: string) => (e: unknown) => (e as { code?: string }).code === c;
