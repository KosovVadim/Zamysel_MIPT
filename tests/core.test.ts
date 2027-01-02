import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { code, realPostgres, setup } from './helpers.ts';
import { LIMITS } from '../src/contract.ts';
import { merge } from '../src/merge.ts';

let t: Awaited<ReturnType<typeof setup>>;
before(async () => { t = await setup(); });
after(() => t.close());

test('A01: повторная установка пресета и навыков не создаёт дублей', async () => {
  await t.access.createProject(t.anna, { name: 'ОСП', preset: 'osp', requestId: 'p1' });
  await t.access.installPreset(t.projectId); await t.graph.installSkills(t.anna, t.projectId);
  const m = await t.graph.manifest(t.anna, t.projectId);
  assert.equal(m.skills.length, 2);
  assert.deepEqual(m.views.map(v => v.id), ['wiki', 'tasks', 'nodes', 'kanban', 'startups', 'experts']);
  assert.equal((await t.access.listProjects(t.anna.userId)).items.length, 1);
  await assert.rejects(t.access.createProject(t.anna, { name: 'Другой', preset: 'osp', requestId: 'p1' }), code('IDEMPOTENCY_MISMATCH'));
});

test('A02: одну ссылку принимает один человек, повтор не создаёт второе членство', async () => {
  const token = await t.token(), people = await Promise.all(['Глеб', 'Дина'].map(t.person));
  const both = await Promise.allSettled(people.map(p => t.access.acceptInvite(p, token)));
  assert.equal(both.filter(r => r.status === 'fulfilled').length, 1);
  const winner = people[both.findIndex(r => r.status === 'fulfilled')];
  const again = await Promise.all([t.access.acceptInvite(winner, token), t.access.acceptInvite({ ...winner, channel: 'mcp' }, token)]);
  assert.equal(again[0].memberId, again[1].memberId);
  // Действующий участник не тратит новую ссылку.
  const fresh = await t.token();
  await t.access.acceptInvite(winner, fresh);
  assert.equal((await t.access.previewInvite(fresh)).projectName, 'ОСП');
  assert.equal((await t.access.members(t.anna, t.projectId)).items.length, 3);
  await t.access.removeMember(t.anna, t.projectId, again[0].memberId);
});

test('приглашение: повтор requestId даёт ту же ссылку, отзыв и срок закрывают её, в базе только хеш', async () => {
  const a = await t.access.invite(t.anna, t.projectId, 'same'), b = await t.access.invite(t.anna, t.projectId, 'same');
  assert.equal(a.url, b.url);
  const token = a.url.split('=')[1];
  assert.equal((await t.db.query('select 1 from invitations where token_hash = $1', [token])).length, 0);
  await t.access.revokeInvite(t.anna, t.projectId, a.inviteId);
  await assert.rejects(t.access.acceptInvite(t.stranger, token), code('INVITE_GONE'));
  const old = await t.token(); await t.db.query(`update invitations set expires_at = now() - interval '1 minute' where revoked_at is null and used_at is null`);
  await assert.rejects(t.access.acceptInvite(t.stranger, old), code('INVITE_GONE'));
  await assert.rejects(t.access.invite(t.boris, t.projectId, 'x'), code('FORBIDDEN'));
});

test('A08: правки разных полей объединяются, одного поля — дают конфликт без потери данных', async () => {
  const { objectId } = await t.create(t.anna, 'task', 'Согласовать встречу');
  const [a, b] = await Promise.all([
    t.ok(t.anna, { op: 'patch', objectId, baseVersion: 1, patch: { fields: { dueDate: '2027-01-15' } } }),
    t.ok(t.boris, { op: 'patch', objectId, baseVersion: 1, patch: { fields: { status: 'doing' } } }),
  ]);
  assert.deepEqual([a.version, b.version].sort(), [2, 3]);
  let o = await t.graph.get(t.anna, t.projectId, objectId);
  assert.deepEqual([o.fields.dueDate, o.fields.status, o.version], ['2027-01-15', 'doing', 3]);
  const f = await t.fail(t.boris, { op: 'patch', objectId, baseVersion: 1, patch: { title: 'Новое имя', fields: { dueDate: '2027-02-01' } } });
  assert.equal(f.status, 409);
  assert.deepEqual(f.error.details, { currentVersion: 3, conflicts: [{ path: 'fields.dueDate', base: null, current: '2027-01-15', proposed: '2027-02-01' }] });
  o = await t.graph.get(t.anna, t.projectId, objectId);
  assert.equal(o.title, 'Согласовать встречу', 'операция с конфликтом отклоняется целиком');
  // Уже равное значение и пустая правка не создают ни версии, ни события.
  const same = await t.ok(t.boris, { op: 'patch', objectId, baseVersion: 1, patch: { fields: { status: 'doing' } } });
  assert.deepEqual([same.version, same.eventId], [3, null]);
});

test('слияние считает длинный текст и массив одним полем', () => {
  const base = { title: 'a', fields: { body: 'x\ny', tags: ['1'] } };
  const { conflicts } = merge(base, { title: 'a', fields: { body: 'x\nz', tags: ['1', '2'] } }, { fields: { body: 'w\ny', tags: ['1', '2'] } });
  assert.deepEqual(conflicts.map(c => c.path), ['fields.body']);
});

test('A09: повтор пакета не выполняет успех второй раз, ошибка исправляется отдельно', async () => {
  const good = { requestId: 'r-good', op: 'create', object: { type: 'note', title: 'Протокол' } }, bad = { requestId: 'r-bad', op: 'create', object: { type: 'task', title: 'Т', fields: { status: 'later' } } };
  const first = await t.mutate(t.anna, good, bad), second = await t.mutate(t.anna, good, bad);
  assert.ok(first[0].ok && second[0].ok && first[0].objectId === second[0].objectId && first[0].eventId === second[0].eventId);
  assert.equal(!second[1].ok && second[1].status, 422);
  assert.ok((await t.mutate(t.anna, { ...bad, object: { type: 'task', title: 'Т', fields: { status: 'todo' } } }))[0].ok);
  const other = await t.fail(t.anna, { ...good, object: { type: 'note', title: 'Другой текст' } });
  assert.equal(other.error.code, 'IDEMPOTENCY_MISMATCH');
  const parallel = await Promise.all([1, 2, 3].map(() => t.ok(t.anna, { requestId: 'r-par', op: 'create', object: { type: 'note', title: 'Один раз' } })));
  assert.equal(new Set(parallel.map(r => r.objectId)).size, 1);
});

test('A10: смена исполнителя, удаление, пустая страница и истёкший курсор', async () => {
  const filters = { types: ['task'], assigneeId: t.borisId };
  const start = await t.graph.list(t.boris, { mode: 'list', projectId: t.projectId, filters });
  const task = await t.create(t.anna, 'task', 'Позвонить эксперту', { assigneeId: t.borisId });
  await t.create(t.anna, 'note', 'Посторонняя заметка');
  let d = await t.graph.sync(t.boris, t.projectId, start.syncCursor, filters);
  assert.deepEqual(d.changes.map(c => [c.kind, c.objectId]), [['created', task.objectId]]);
  assert.equal((await t.graph.sync(t.boris, t.projectId, d.nextCursor, filters)).changes.length, 0);
  await t.ok(t.boris, { op: 'patch', objectId: task.objectId, baseVersion: 1, patch: { fields: { status: 'doing' } } });
  await t.ok(t.anna, { op: 'patch', objectId: task.objectId, baseVersion: 2, patch: { fields: { assigneeId: t.annaId } } });
  await t.ok(t.anna, { op: 'patch', objectId: task.objectId, baseVersion: 3, patch: { fields: { assigneeId: t.borisId } } });
  await t.ok(t.anna, { op: 'delete', objectId: task.objectId, baseVersion: 4 });
  // Страницы по одному событию не теряют и не дублируют изменения.
  const seen: string[] = []; let cursor = d.nextCursor, more = true;
  while (more) { d = await t.graph.sync(t.boris, t.projectId, cursor, filters, 1); seen.push(...d.changes.map(c => c.kind)); cursor = d.nextCursor; more = d.hasMore; }
  assert.deepEqual(seen, ['updated', 'removed', 'added', 'deleted']);
  await assert.rejects(t.graph.sync(t.boris, t.projectId, cursor), code('VALIDATION'), 'другой фильтр');
  await assert.rejects(t.graph.sync(t.anna, t.projectId, cursor, filters), code('VALIDATION'), 'чужой курсор');
  // Модель переписывает курсор сама: он короткий, а любая опечатка даёт понятную ошибку, а не пропущенные события.
  assert.ok(cursor.length <= 36, cursor);
  for (const typo of [cursor.replace(/^\d/, d => String((+d + 1) % 10)), cursor.slice(0, -1), cursor + '0', cursor.replaceAll('.', '')]) await assert.rejects(t.graph.sync(t.boris, t.projectId, typo, filters), code('VALIDATION'), typo);
  const later = mock.method(Date, 'now', () => new Date().getTime() + (LIMITS.cursorDays + 1) * 86_400_000);
  await assert.rejects(t.graph.sync(t.boris, t.projectId, cursor, filters), code('CURSOR_EXPIRED')); later.mock.restore();
  await assert.rejects(t.graph.sync(t.boris, t.projectId, Buffer.from('{"p":"прежний формат"}').toString('base64url'), filters), code('CURSOR_EXPIRED'));
  await assert.rejects(t.graph.get(t.anna, t.projectId, task.objectId), code('NOT_FOUND'));
});

test('списки: стабильные страницы, представления и граница снимка', async () => {
  for (let i = 0; i < 7; i++) await t.create(t.anna, 'startup', 'Одинаковое имя', { stage: 'MVP' });
  const ids: string[] = []; let cursor: string | undefined, sync = new Set<string>();
  do { const p = await t.graph.list(t.boris, { mode: 'list', projectId: t.projectId, view: 'startups', limit: 3, cursor }); ids.push(...p.items.map(i => i.id)); sync.add(p.syncCursor); cursor = p.nextCursor ?? undefined; } while (cursor);
  assert.equal(new Set(ids).size, 7); assert.equal(ids.length, 7); assert.equal(sync.size, 1);
});

test('A06: импорт обновляет ту же запись, бережёт ручные правки и не принимает старую выгрузку', async () => {
  const src = (day: number) => [{ source: 'Каталог программ', externalId: 'start-1', url: 'https://example.org/start', revision: `r${day}`, fetchedAt: `2026-12-${day}T09:00:00Z` }];
  const object = (deadline: string, day: number, audience = 'Студенты') => ({ op: 'create', object: { type: 'program', title: 'Старт', fields: { deadline, audience }, sources: src(day) } });
  const first = await t.ok(t.anna, object('2027-01-31', 10));
  const again = await t.ok(t.boris, object('2027-01-31', 11));
  assert.deepEqual([again.objectId, again.version, again.eventId], [first.objectId, 1, null]);
  await t.ok(t.boris, { op: 'patch', objectId: first.objectId, baseVersion: 1, patch: { fields: { period: 'весна', audience: 'Аспиранты' } } });
  const note = await t.create(t.anna, 'note', 'Разбор программы', { body: 'важно' }, { links: [{ relation: 'mentions', toId: first.objectId }] });
  const updated = await t.ok(t.anna, object('2027-02-15', 12));
  let o = await t.graph.get(t.anna, t.projectId, first.objectId);
  assert.deepEqual([updated.objectId, o.fields.deadline, o.fields.period, o.fields.audience], [first.objectId, '2027-02-15', 'весна', 'Аспиранты']);
  assert.equal(o.incoming[0].fromId, note.objectId);
  assert.equal((await t.fail(t.anna, object('2026-01-01', 11))).error.code, 'STALE_SOURCE');
  const clash = await t.fail(t.anna, object('2027-02-15', 13, 'Школьники'));
  assert.deepEqual((clash.error.details.conflicts as any[])[0], { path: 'fields.audience', base: 'Студенты', current: 'Аспиранты', proposed: 'Школьники' });
  await t.ok(t.boris, { op: 'source_check', objectId: first.objectId, source: 'Каталог программ', ok: false, reason: 'Таймаут' });
  o = await t.graph.get(t.anna, t.projectId, first.objectId);
  assert.deepEqual([o.sources[0].status, o.sources[0].reason, o.sources[0].checkedAt, o.fields.deadline], ['unverified', 'Таймаут', '2026-12-12T09:00:00.000Z', '2027-02-15']);
  // Без устойчивого ID одинаковое имя не склеивает карточки.
  const [x, y] = [await t.create(t.anna, 'program', 'Тёзка'), await t.create(t.anna, 'program', 'Тёзка')];
  assert.notEqual(x.objectId, y.objectId);
});

test('A03: посторонний не получает ни данных, ни признаков их существования', async () => {
  const { objectId } = await t.create(t.anna, 'note', 'Секрет'), other = await t.access.createProject(t.stranger, { name: 'Чужой', requestId: 'c' });
  const cursor = (await t.graph.manifest(t.anna, t.projectId)).cursor, missing = randomUUID();
  const calls = (p: string, id: string) => [() => t.graph.manifest(t.stranger, p), () => t.graph.get(t.stranger, p, id), () => t.graph.sync(t.stranger, p, cursor), () => t.graph.activity(t.stranger, p, undefined, id),
    () => t.graph.list(t.stranger, { mode: 'list', projectId: p }), () => t.search.search(t.stranger, { mode: 'search', projectId: p, text: 'Секрет' }), () => t.graph.mutate(t.stranger, p, [], 't'),
    () => t.files.read(t.stranger, p, id), () => t.access.members(t.stranger, p), () => t.graph.schema(t.stranger, p, 'note'), () => t.files.prepare(t.stranger, p, { name: 'a', mime: 'text/plain', size: 1, requestId: 'x' })];
  for (const [i, call] of calls(t.projectId, objectId).entries()) {
    const text = async (f: () => Promise<unknown>) => { try { await f(); return 'доступ открыт'; } catch (e) { return `${(e as any).code} ${(e as any).message}`; } };
    const real = await text(call);
    assert.match(real, /^NOT_FOUND/, String(i));
    assert.equal(real, await text(calls(missing, missing)[i]), 'ответ не отличается от несуществующего проекта');
  }
  assert.deepEqual((await t.search.search(t.stranger, { mode: 'search', text: 'Секрет' })).items, []);
  // ID из чужого проекта нельзя прочитать или связать через свой.
  await assert.rejects(t.graph.get(t.stranger, other.id, objectId), code('NOT_FOUND'));
  const mine = await t.graph.mutate(t.stranger, other.id, [{ requestId: '1', op: 'create', object: { type: 'note', title: 'Моё', fields: {}, links: [{ relation: 'mentions', toId: objectId }] } }], 't');
  assert.equal(!mine.results[0].ok && mine.results[0].error.code, 'NOT_FOUND');
  assert.deepEqual((await t.graph.activity(t.stranger, other.id, undefined, objectId)).items, []);
});

test('права владельца, связи, неизвестные поля и назначения', async () => {
  assert.equal((await t.fail(t.boris, { op: 'create', object: { type: 'skill', title: 'Свой навык' } })).error.code, 'FORBIDDEN');
  assert.equal((await t.fail(t.anna, { op: 'create', object: { type: 'task', title: 'x', fields: { prio: 'high' } } })).status, 422);
  assert.equal((await t.fail(t.anna, { op: 'create', object: { type: 'task', title: 'x', fields: { dueDate: '2027-02-30' } } })).status, 422);
  assert.equal((await t.fail(t.anna, { op: 'create', object: { type: 'file', title: 'x.pdf' } })).status, 422);
  const s = await t.create(t.anna, 'startup', 'Биосенсор'), e = await t.create(t.anna, 'expert', 'Анна Белова'), p = await t.create(t.anna, 'program', 'Гранты');
  const linked = await t.ok(t.boris, { op: 'link', objectId: s.objectId, baseVersion: 1, relation: 'advised_by', toId: e.objectId });
  assert.equal(linked.version, 2);
  assert.equal((await t.ok(t.anna, { op: 'link', objectId: s.objectId, baseVersion: 1, relation: 'applies_to', toId: p.objectId })).version, 3, 'разные связи независимы');
  assert.equal((await t.fail(t.anna, { op: 'link', objectId: s.objectId, baseVersion: 3, relation: 'advised_by', toId: p.objectId })).status, 422);
  assert.equal((await t.fail(t.anna, { op: 'link', objectId: s.objectId, baseVersion: 3, relation: 'mentions', toId: s.objectId })).status, 404);
  await t.ok(t.anna, { op: 'delete', objectId: e.objectId, baseVersion: 1 });
  assert.deepEqual((await t.graph.get(t.anna, t.projectId, s.objectId)).links.map(l => l.toId), [p.objectId], 'связь с удалённым скрыта');
  const def = await t.graph.schema(t.anna, t.projectId, 'startup'), { type: _, version: __, ...plain } = def;
  await assert.rejects(t.graph.extendSchema(t.boris, t.projectId, 'startup', plain), code('FORBIDDEN'));
  await assert.rejects(t.graph.extendSchema(t.anna, t.projectId, 'startup', { ...plain, fields: { ...plain.fields, stage: { type: 'text', label: 'Стадия' } } }), code('MIGRATION_REQUIRED'));
  assert.equal((await t.graph.extendSchema(t.anna, t.projectId, 'startup', { ...plain, fields: { ...plain.fields, inn: { type: 'text', label: 'ИНН' } } })).version, 2);
  await t.ok(t.anna, { op: 'patch', objectId: s.objectId, baseVersion: 3, patch: { fields: { inn: '7700' } } });
});

test('служебные имена, регистр ID, удалённый сосед и недопустимые символы', async () => {
  assert.equal((await t.fail(t.anna, { op: 'create', object: { type: 'note', title: 'x', fields: { constructor: 'y' } } })).status, 422);
  const a = await t.create(t.anna, 'note', 'Первая'), b = await t.create(t.anna, 'note', 'Вторая');
  assert.equal((await t.fail(t.anna, { op: 'link', objectId: a.objectId, baseVersion: 1, relation: 'constructor', toId: b.objectId })).status, 422);
  const link = { op: 'link', objectId: a.objectId, relation: 'mentions' };
  await t.ok(t.anna, { ...link, baseVersion: 1, toId: b.objectId });
  assert.equal((await t.ok(t.anna, { ...link, baseVersion: 2, toId: b.objectId.toUpperCase() })).eventId, null, 'тот же ID в верхнем регистре — та же связь');
  assert.equal((await t.fail(t.anna, { op: 'create', object: { type: 'task', title: 'x', fields: { assigneeId: t.borisId.toUpperCase() } } })).status, 422);
  const near = () => t.graph.list(t.anna, { mode: 'list', projectId: t.projectId, filters: { relatedTo: b.objectId } });
  assert.equal((await near()).items.length, 1); await t.ok(t.anna, { op: 'delete', objectId: b.objectId, baseVersion: 1 }); assert.equal((await near()).items.length, 0);
  assert.equal((await t.fail(t.anna, { op: 'create', object: { type: 'note', title: 'a\0b' } })).status, 422);
});
test('обрыв соединения с базой посреди транзакции не завершает процесс', { skip: !realPostgres && 'нужен настоящий Postgres' }, async () => {
  await assert.rejects(t.db.transaction(async tx => {
    const [{ pid }] = await tx.query('select pg_backend_pid() as pid');
    await t.db.query('select pg_terminate_backend($1)', [pid]); await new Promise(r => setTimeout(r, 100));
    await tx.query('select 1');
  }));
  assert.equal((await t.db.query('select 1 as ok'))[0].ok, 1);
});

test('история показывает человека, канал и смысл правки', async () => {
  const { objectId } = await t.create(t.anna, 'task', 'Подготовить демо', { assigneeId: t.borisId });
  await t.ok({ ...t.boris, channel: 'mcp' }, { op: 'patch', objectId, baseVersion: 1, patch: { fields: { status: 'doing' } } });
  const { items } = await t.graph.activity(t.anna, t.projectId, undefined, objectId);
  assert.deepEqual(items.map(i => [i.actor.displayName, i.channel, i.summary]), [['Борис', 'mcp', 'Статус: К работе → В работе'], ['Анна', 'web', 'Создано: задача']]);
});

test('A11: отзыв доступа закрывает всё сразу и запрещает новые назначения', async () => {
  const cursor = (await t.graph.manifest(t.boris, t.projectId)).cursor;
  const task = await t.create(t.anna, 'task', 'Старое поручение', { assigneeId: t.borisId });
  await assert.rejects(t.access.removeMember(t.anna, t.projectId, t.annaId), code('LAST_OWNER'));
  await t.access.removeMember(t.anna, t.projectId, t.borisId);
  await assert.rejects(t.graph.sync(t.boris, t.projectId, cursor), code('NOT_FOUND'));
  await assert.rejects(t.graph.mutate(t.boris, t.projectId, [], 't'), code('NOT_FOUND'));
  assert.deepEqual((await t.search.search(t.boris, { mode: 'search', text: 'поручение' })).items, []);
  assert.equal((await t.graph.get(t.anna, t.projectId, task.objectId)).fields.assigneeId, t.borisId, 'старое назначение видно');
  assert.equal((await t.fail(t.anna, { op: 'create', object: { type: 'task', title: 'Новое', fields: { assigneeId: t.borisId } } })).status, 422);
  // Возвращение по новой ссылке сохраняет прежнего участника.
  assert.equal((await t.access.acceptInvite(t.boris, await t.token())).memberId, t.borisId);
});

test('Общая ссылка, права, счётчики и отзыв', async () => {
  const { access, anna, boris, stranger } = t;
  const data = { name: 'Рабочая группа', description: 'Описание', icon: '23' };
  const { id } = await access.createProject(anna, { ...data, requestId: randomUUID() });
  const { url } = await access.invite(anna, id, randomUUID(), true);
  const token = new URL(url).hash.slice(8);
  const member = await access.acceptInvite(boris, token);
  await access.acceptInvite(stranger, token);
  await assert.rejects(access.updateProject(boris, id, data), code('FORBIDDEN'));
  const item = (await access.listProjects(anna.userId)).items.find(p => p.id === id)!;
  assert.equal(item.people, 3);
  assert.equal(item.icon, '23');
  assert.equal(item.description, data.description);
  await access.seen(anna, id, Number(item.seq));
  assert.equal((await access.listProjects(anna.userId)).items.find(p => p.id === id)?.unread, 0);
  await access.removeMember(anna, id, member.memberId);
  await assert.rejects(access.acceptInvite(boris, token));
  await access.revokeShared(anna, id);
  await assert.rejects(access.previewInvite(token));
});

test('AX: task and selective wiki context, grounded confidence and invalidation',async()=>{
  const {anna,projectId}=t;
  const contextTail='После удачного подключения вспоминали кофемашину.';
  const fields={contextTail,planConfidence:'high',planBasis:'Решение от 31 декабря — проверить поиск'};
  const {objectId}=await t.create(anna,'task','Проверить поиск',fields);
  const note=await t.create(anna,'note','Решение',{contextTail});
  const plain=await t.create(anna,'note','Справка',{body:'Словарь'});
  const hits=await t.search.search(anna,{projectId,mode:'search',text:'кофемашину'});
  assert.ok([objectId,note.objectId].every(id=>hits.items.some(i=>i.id===id)));
  assert.equal((await t.graph.get(anna,projectId,plain.objectId)).fields.contextTail,undefined);
  for(const [type,values] of [['task',{planConfidence:'low'}],['task',{...fields,planConfidence:'maybe'}],['note',fields],['note',{contextTail:'x'.repeat(801)}]] as const)
    await t.fail(anna,{op:'create',object:{type,title:'Недопустимо',fields:values}});
  await t.ok(anna,{op:'patch',objectId,baseVersion:1,patch:{fields:{status:'doing'}}});
  assert.equal((await t.graph.get(anna,projectId,objectId)).fields.planConfidence,'high');
  await t.ok(anna,{op:'patch',objectId,baseVersion:2,patch:{title:'Новая цель'}});
  const updated=await t.graph.get(anna,projectId,objectId);
  assert.equal(updated.fields.planConfidence,undefined);
  assert.equal(updated.fields.planBasis,undefined);
  assert.equal(updated.fields.contextTail,contextTail);
  await t.fail(anna,{op:'patch',objectId,baseVersion:2,patch:{fields}});
});

test('AX: upgrade existing task and wiki schemas once, preserving custom fields',async()=>{
  const {readFile}=await import('node:fs/promises');
  const sql=await readFile(new URL('../migrations/012_task_context.sql',import.meta.url),'utf8');
  const {id}=await t.access.createProject(t.anna,{name:'Архив',requestId:'ax-legacy'});
  await t.db.query(`update schemas set definition=jsonb_set(definition::jsonb,'{fields}',
    ((definition->'fields')::jsonb - 'contextTail' - 'planConfidence' - 'planBasis') ||
    '{"custom":{"type":"text","label":"Особое"}}'::jsonb)::json where project_id=$1 and type in ('task','note')`,[id]);
  await t.db.exec(sql);
  await t.db.exec(sql);
  for(const type of ['task','note']){
    const schema=await t.graph.schema(t.anna,id,type);
    assert.equal(schema.version,2);
    assert.equal(schema.fields.custom.label,'Особое');
    assert.equal(schema.fields.contextTail.type,'text');
    assert.equal(!!schema.fields.planConfidence,type==='task');
  }
});

test('Локальные ссылки связывают заметку и задачи атомарно, повтор не создаёт копий', async () => {
  const note = { requestId: randomUUID(), op: 'create', object: { type: 'note', title: 'Бриф', fields: { body: 'А'.repeat(600) } } };
  const task = { requestId: randomUUID(), op: 'create', object: { type: 'task', title: 'Питч', links: [{ relation: 'about', toId: '$1' }] } };
  const broken = await t.mutate(t.anna, note, { ...task, object: { ...task.object, links: [{ relation: 'about', toId: '$2' }] } });
  assert.deepEqual(broken.map(r => !r.ok && r.error.code), ['BATCH_ABORTED', 'INVALID_REFERENCE']);
  assert.equal((await t.db.query('select 1 from requests where request_id=$1', [note.requestId])).length, 0);
  const batch = [note, task, { ...task, requestId: randomUUID(), object: { ...task.object, title: 'Слайды', links: [{relation:'about',toId:'$2'}] } }];
  const result = await t.mutate(t.anna, ...batch);
  assert.deepEqual(await t.mutate(t.anna, ...batch), result);
  const [n, a, b] = result;
  assert.ok(n.ok && a.ok && b.ok, JSON.stringify(result));
  const path = [n.objectId, a.objectId, b.objectId];
  assert.deepEqual((await t.graph.breadcrumbs(t.boris, t.projectId, path)).map(o => o.id), path);
  await assert.rejects(t.graph.breadcrumbs(t.boris, t.projectId, [n.objectId, b.objectId]));
  await assert.rejects(t.graph.notePreviews(t.stranger, t.projectId, a.objectId));
  assert.deepEqual(await t.graph.notePreviews(t.anna, t.projectId, a.objectId), [{id:n.objectId, version:1, excerpt:'А'.repeat(480)}]);
  assert.equal((await t.graph.get(t.anna,t.projectId,a.objectId)).links[0].toId,n.objectId);
});
