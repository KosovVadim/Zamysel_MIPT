// Демонабор. Все люди, команды и программы вымышлены и помечены «Демоданные». Повторный запуск ничего не дублирует.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hashPassword, sha, type Ctx } from '../src/access.ts';
import type { App } from '../src/app.ts';
import { operation } from '../src/contract.ts';
import { importSource } from '../src/sources.ts';

const SOURCE = 'Демоданные', FETCHED = '2026-12-22T09:00:00Z';
export const PEOPLE = { anna: { login: 'anna.demo', name: 'Анна Лебедева' }, boris: { login: 'boris.demo', name: 'Борис Климов' }, vera: { login: 'vera.demo', name: 'Вера Соколова' } };
type Item = { key: string; type: string; title: string; fields: Record<string, unknown>; links?: [relation: string, key: string][] };

const items = (annaId: string, borisId: string): Item[] => [
  { key: 'expert-market', type: 'expert', title: 'Мария Орлова', fields: { competencies: 'Стратегия продаж B2B, первые клиенты, переговоры с крупными компаниями', profile: 'Десять лет запускает продажи технологических продуктов. Помогает сформулировать предложение и провести первые встречи с заказчиками.', contact: 'orlova@example.org' } },
  { key: 'expert-ip', type: 'expert', title: 'Игорь Савельев', fields: { competencies: 'Патенты, защита интеллектуальной собственности, лицензионные договоры', profile: 'Проверяет патентную чистоту и помогает оформить права команды и университета.', contact: 'saveliev@example.org' } },
  { key: 'expert-ml', type: 'expert', title: 'Тимур Галиев', fields: { competencies: 'Машинное обучение, компьютерное зрение, качество данных', profile: 'Помогает выбрать метрики модели, собрать разметку и перенести прототип на встраиваемые устройства.', contact: 'galiev@example.org' } },
  { key: 'startup-sensor', type: 'startup', title: 'БиоСенсор', fields: { stage: 'MVP', request: 'Найти первых заказчиков среди частных лабораторий', description: 'Портативный прибор для экспресс-анализа крови. Есть работающий MVP, испытания прошли в двух лабораториях.' }, links: [['applies_to', 'demo-program-market']] },
  { key: 'startup-weld', type: 'startup', title: 'ШовКонтроль', fields: { stage: 'Идея', request: 'Собрать прототип и оценить качество распознавания дефектов', description: 'Камера и нейросеть находят дефекты сварных швов на производстве.' }, links: [['advised_by', 'expert-ml'], ['applies_to', 'demo-program-start']] },
  { key: 'note-process', type: 'note', title: 'Как мы ведём команды', fields: { summary: 'Порядок работы от первой встречи до передачи эксперту', body: '# Первая встреча\nФиксируем стадию, запрос и ограничения команды в карточке стартапа.\n\n# Подбор программы\nСверяем аудиторию, условия и срок. В ответе всегда даём ссылку на источник и дату проверки.\n\n# Передача эксперту\nСвязываем стартап с экспертом и ставим одну задачу с исполнителем. Новую переписку не заводим.' }, links: [['mentions', 'demo-program-start'], ['mentions', 'demo-program-market']] },
  { key: 'shared', type: 'shared_context', title: 'Правила работы ОСП', fields: { body: 'Проверяйте актуальность записей. Сохраняйте итог в задаче и указывайте источник.' }, links: [['context', 'note-process']] },
  { key: 'node-program', type: 'node', title: 'Аналитик программ', fields: { agent: 'Claude Code', tools: ['MCP', 'PDF'], keywords: ['условия', 'сроки'], purpose: 'Сверяет условия и сроки заявок' }, links: [['context', 'demo-program-market']] },
  { key: 'node-data', type: 'node', title: 'Аналитик данных', fields: { agent: 'Codex', tools: ['Python', 'SQL'], keywords: ['дефектов', 'метрики'], purpose: 'Проверяет выборки и метрики' }, links: [['context', 'startup-weld'], ['context', 'expert-ml']] },
  { key: 'node-general', type: 'node', title: 'Координатор', fields: { agent: 'MCP', tools: ['Поиск'], purpose: 'Ведёт очередь команды', state: 'paused' } },
  { key: 'task-terms', type: 'task', title: 'Проверить условия «Выхода к заказчику» для БиоСенсора', fields: { status: 'doing', assigneeId: annaId, dueDate: '2027-01-12', description: 'Нужно подтвердить, что письма от лабораторий подходят под требования.' }, links: [['about', 'startup-sensor'], ['about', 'demo-program-market']] },
  { key: 'task-metrics', type: 'task', title: 'Собрать примеры дефектов для ШовКонтроля', fields: { status: 'todo', assigneeId: borisId, dueDate: '2027-01-20' }, links: [['about', 'startup-weld']] },
  { key: 'task-legal', type: 'task', title: 'Получить согласие университета на патент', fields: { status: 'blocked', assigneeId: borisId, description: 'Ждём ответа юридического отдела.' }, links: [['about', 'startup-sensor'], ['about', 'expert-ip']] },
  { key: 'task-intro', type: 'task', title: 'Провести первую встречу с БиоСенсором', fields: { status: 'done', assigneeId: annaId }, links: [['about', 'startup-sensor']] },
];

export async function seedDemo(app: App, dataDir: string) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const file = join(dataDir, 'demo-accounts.json');
  const saved: Record<string, string> = await readFile(file, 'utf8').then(JSON.parse, () => ({}));
  const ctx = {} as Record<keyof typeof PEOPLE, Ctx>;
  for (const [key, p] of Object.entries(PEOPLE) as [keyof typeof PEOPLE, typeof PEOPLE.anna][]) {
    const [known] = await app.db.query<{ id: string; demo: boolean }>('select id, demo from users where login = $1', [p.login]);
    if (known && !known.demo) throw new Error(`Логин ${p.login} занят обычной учётной записью`);
    const password = saved[p.login] ??= randomBytes(12).toString('base64url');
    if (known) await app.db.query('update users set password_hash = $2 where id = $1', [known.id, await hashPassword(password)]);
    ctx[key] = { userId: known?.id ?? (await app.access.createUser({ ...p, password, demo: true })).id, channel: 'system' };
  }
  await writeFile(file, JSON.stringify(saved, null, 2), { mode: 0o600 });

  const project = await app.createProject(ctx.anna, { name: 'ОСП МФТИ · Демоданные', preset: 'osp', requestId: 'demo-osp', demo: true });
  const closed = await app.createProject(ctx.vera, { name: 'Закрытый проект · Демоданные', preset: 'osp', requestId: 'demo-closed', demo: true });
  const joined = (await app.access.members(ctx.anna, project.id)).items.some(m => m.displayName === PEOPLE.boris.name);
  if (!joined) await app.access.acceptInvite(ctx.boris, new URL((await app.access.invite(ctx.anna, project.id, `demo-${Date.now()}`)).url).hash.slice('#invite='.length));
  await app.access.setTrustedSources(ctx.anna, project.id, ['Демоданные: каталог программ', SOURCE, 'Пресет ОСП']);
  const members = (await app.access.members(ctx.anna, project.id)).items, id = (name: string) => members.find(m => m.displayName === name)!.memberId;

  // Уже изменённые демообъекты не перезаписываются: создаётся только то, чего ещё нет.
  const known = async (projectId: string) => new Map((await app.db.query<{ external_id: string; object_id: string }>('select external_id, object_id from sources where project_id = $1', [projectId])).map(s => [s.external_id, s.object_id]));
  let ids = await known(project.id);
  if (!ids.has('demo-program-start')) await importSource(app, ctx.anna, project.id, 'Демоданные: каталог программ', async () => JSON.parse(await readFile(join(import.meta.dirname, 'programs.json'), 'utf8')));
  ids = await known(project.id);
  const add = async (who: Ctx, projectId: string, i: Item) => {
    if (ids.has(i.key)) return;
    const { results: [r] } = await app.graph.mutate(who, projectId, [operation.parse({ requestId: `demo-${i.key}`, op: 'create', object: { type: i.type, title: i.title, fields: i.fields,
      links: i.links?.map(([relation, key]) => ({ relation, toId: ids.get(key) })), sources: [{ source: SOURCE, externalId: i.key, fetchedAt: FETCHED }] } })], 'demo');
    if (!r.ok) throw new Error(`Демоданные «${i.title}»: ${r.error.message}`);
    ids.set(i.key, r.objectId);
    if (i.key === 'task-terms' || i.key === 'task-metrics') {
      const nodeId = ids.get(i.key === 'task-terms' ? 'node-program' : 'node-data');
      if (nodeId) {
        const { results: [route] } = await app.graph.mutate(who, projectId, [{ op: 'dispatch', requestId: 'route-' + i.key, objectId: r.objectId, baseVersion: 1, nodeId }], 'demo');
        if (!route.ok) throw new Error(route.error.message);
        if (i.fields.status === 'doing') await app.graph.mutate(who, projectId, [
          { op: 'work', requestId: 'start-' + i.key, objectId: r.objectId, baseVersion: route.version, nodeId, status: 'doing' },
        ], 'demo');
      }
    }
  };
  for (const i of items(id(PEOPLE.anna.name), id(PEOPLE.boris.name))) await add(ctx.anna, project.id, i);
  const pdf = await readFile(join(import.meta.dirname, 'pamyatka.pdf'));
  const [file_] = await app.db.query(`select a.object_id from attachments a join objects o on o.id = a.object_id where o.project_id = $1 and a.sha256 = $2`, [project.id, sha(pdf)]);
  if (!file_) {
    const up = await app.files.prepare(ctx.anna, project.id, { name: 'Памятка трекера (демо).pdf', mime: 'application/pdf', size: pdf.length, requestId: 'demo-file' });
    await app.files.transfer(up.url.split('/files/')[1], 'PUT', new Blob([new Uint8Array(pdf)]).stream());
    await app.files.complete(ctx.anna, project.id, { uploadId: up.uploadId, requestId: 'demo-file' });
  }
  ids = await known(closed.id);
  await add(ctx.vera, closed.id, { key: 'closed-expert', type: 'expert', title: 'Закрытый эксперт', fields: { competencies: 'Выход на рынок, продажи и первые клиенты закрытого проекта' } });
  await app.files.idle();
  return { projectId: project.id, closedProjectId: closed.id, ctx, accountsFile: file };
}
/** Удаляет только помеченное как демо. Обычные проекты и люди не затрагиваются. */
export async function resetDemo(app: App) {
  const files = await app.db.query<{ object_key: string }>('select a.object_key from attachments a join objects o on o.id = a.object_id join projects p on p.id = o.project_id where p.demo');
  const projects = await app.db.query('delete from projects where demo returning id');
  await app.db.query('delete from users u where demo and not exists (select 1 from memberships m where m.user_id = u.id)');
  await app.files.removeBytes(files.map(f => f.object_key));
  return projects.length;
}
