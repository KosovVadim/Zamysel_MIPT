// Качество и честность поиска на настоящей модели и демонаборе.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { seedDemo } from '../demo/seed.ts';
import { createApp } from '../src/app.ts';
import { migrate, openDatabase } from '../src/db.ts';
import { localEmbedder } from '../src/embeddings.ts';
import { importSource } from '../src/sources.ts';
import { testDatabase } from './helpers.ts';

let app: Awaited<ReturnType<typeof createApp>>, demo: Awaited<ReturnType<typeof seedDemo>>, dir: string, stop: (() => Promise<void>) | undefined;
before(async () => {
  const embedder = await localEmbedder('.models');
  const { url, drop } = await testDatabase(); dir = await mkdtemp(join(tmpdir(), 'zamysel-'));
  const db = await openDatabase({ url }); await migrate(db);
  app = await createApp({ db, publicUrl: 'http://test.local', secret: 'k', filesDir: join(dir, 'files'), embedder });
  stop = async () => { await app.files.stop(); await db.close(); await drop(); await rm(dir, { recursive: true, force: true }); };
  demo = await seedDemo(app, dir);
});
after(() => stop?.());
const ask = (text: string, more = {}) => app.search.search(demo.ctx.anna, { mode: 'search', text, ...more });

test('A05: русские вопросы без буквального совпадения находят нужный объект', async () => {
  const questions = JSON.parse(await readFile('demo/questions.json', 'utf8')) as { text: string; expect: string | null; types?: string[]; page?: number; first?: boolean }[];
  let hit = 0, first = 0, sourced = 0, leaks = 0; const answered = questions.filter(q => q.expect), missed: string[] = [];
  for (const q of questions) {
    const r = await ask(q.text, q.types ? { filters: { types: q.types } } : {});
    leaks += r.items.filter(i => i.projectId === demo.closedProjectId || i.title === 'Закрытый эксперт').length;
    if (!q.expect) { assert.ok(r.weak, `«${q.text}»: отсутствие ответа должно быть помечено`); continue; }
    assert.ok(!r.weak, `«${q.text}» ошибочно помечен слабым`);
    const at = r.items.findIndex(i => i.title === q.expect);
    if (at < 0) { missed.push(q.text); continue; }
    hit++; if (at === 0) first++;
    if (q.first) assert.equal(at, 0, `точное название «${q.text}» должно быть первым`);
    const s = r.items[at].source;
    if (s.objectId === r.items[at].id && (q.page ? s.page === q.page : !!s.checkedAt)) sourced++;
  }
  console.log(`# вопросов с ответом ${answered.length}: в первых пяти ${hit}, первым ${first}, с верным источником ${sourced}; без ответа ${questions.length - answered.length}; утечек ${leaks}`);
  assert.equal(leaks, 0); assert.deepEqual(missed, []); assert.equal(sourced, hit);
});

test('A05: точный ID и свежая версия доступны, не дожидаясь индекса; старые фрагменты не выдаются', async () => {
  const [expert] = (await ask('Мария Орлова')).items;
  assert.equal((await ask(expert.id)).items[0].id, expert.id);
  await app.files.stop(); // индексатор остановлен: векторы не досчитываются
  await app.graph.mutate(demo.ctx.anna, demo.projectId, [{ requestId: 'fresh', op: 'patch', objectId: expert.id, baseVersion: expert.version, patch: { fields: { competencies: 'Подводная археология', profile: null } } }], 't');
  assert.equal((await app.graph.get(demo.ctx.anna, demo.projectId, expert.id)).fields.competencies, 'Подводная археология');
  const old = await ask('стратегия продаж B2B и первые клиенты');
  assert.ok(!old.items.some(i => i.snippet.includes('Стратегия продаж B2B')), 'старый фрагмент не выдаётся как свежий');
  const now = await ask('подводная археология');
  assert.equal(now.items[0].id, expert.id); assert.equal(now.indexing, 1);
});

test('завершение старой задачи индексации не заменяет новую версию', async () => {
  const files = new (await import('../src/files.ts')).Files({ db: app.db, graph: app.graph, dir: join(dir, 'files'), origin: 'http://test.local', embedder: { model: 'slow', embed: async texts => {
    // Пока считаются векторы старого текста, карточку меняют ещё раз.
    if (!raced) { raced = true; const o = await app.graph.get(demo.ctx.anna, demo.projectId, id); await app.graph.mutate(demo.ctx.anna, demo.projectId, [{ requestId: 'race', op: 'patch', objectId: id, baseVersion: o.version, patch: { fields: { competencies: 'Вулканология' } } }], 't'); }
    return texts.map(() => Array(384).fill(0.05)); } } });
  let raced = false; const id = (await ask('подводная археология')).items[0].id;
  await app.db.query(`delete from outbox where object_id <> $1`, [id]);
  await files.idle();
  const rows = await app.db.query('select c.text, c.model from chunks c where object_id = $1', [id]);
  assert.ok(raced); assert.equal(rows.length, 1); assert.equal(rows[0].model, 'slow'); assert.match(rows[0].text, /^Компетенции: Вулканология/);
  assert.equal((await app.db.query('select 1 from outbox')).length, 0);
  await files.stop();
});

test('A06: недоступный источник сохраняет последнюю версию с датой проверки', async () => {
  const name = 'Демоданные: каталог программ';
  const r = await importSource(app, demo.ctx.anna, demo.projectId, name, async () => { throw new Error('нет соединения'); });
  assert.deepEqual([r.ok, !r.ok && r.unverified], [false, 2]);
  const [p] = (await ask('Выход к заказчику')).items;
  assert.deepEqual([p.source.status, p.source.checkedAt, p.source.name], ['unverified', '2026-12-22T09:00:00.000Z', name]);
  const data = JSON.parse(await readFile('demo/programs.json', 'utf8')); data.fetchedAt = '2026-12-23T09:00:00Z'; data.items[1].fields.deadline = '2027-02-10';
  await importSource(app, demo.ctx.anna, demo.projectId, name, async () => data);
  const o = await app.graph.get(demo.ctx.boris, demo.projectId, p.id);
  assert.deepEqual([o.fields.deadline, o.sources[0].status, o.sources[0].checkedAt, o.sources[0].trusted], ['2027-02-10', 'ok', '2026-12-23T09:00:00.000Z', true]);
  assert.equal((await app.graph.list(demo.ctx.anna, { mode: 'list', projectId: demo.projectId, filters: { types: ['program'] } })).items.length, 2);
});

test('A13: без векторов поиск явно деградирует, но находит слова и точные названия', async () => {
  const { Search } = await import('../src/search.ts');
  for (const embedder of [null, { model: 'x', embed: async () => { throw new Error('упал'); } }]) {
    const r = await new Search(app.db, embedder).search(demo.ctx.anna, { mode: 'search', text: 'патенты и лицензионные договоры' });
    assert.equal(r.degraded, true); assert.ok(r.reason); assert.equal(r.items[0].title, 'Игорь Савельев');
  }
});
