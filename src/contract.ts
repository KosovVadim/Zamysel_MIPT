// Единственный источник контракта: отсюда берутся валидация HTTP и MCP, openapi.json и контрактные тесты.
import { z } from 'zod';
import { jiraEndpoints } from './jira-contract.ts';

export class Fault extends Error {
  code: string; status: number; details: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message); this.status = status; this.code = code; this.details = details;
  }
}
export const notFound = (message = 'Объект не найден или недоступен.') => new Fault(404, 'NOT_FOUND', message);

export const LIMITS = {
  batch: 50, list: 20, search: 5, maxPage: 100, jsonBytes: 1_000_000, fileBytes: 20 * 1024 * 1024,
  inviteHours: 48, cursorDays: 30, sessionDays: 14,
};

// ---------- Общие части ----------
const id = z.string().min(1).max(64).toLowerCase(); // UUID в любом регистре — один и тот же объект
const requestId = z.string().min(1).max(100).describe('Ключ повтора. Повтор с тем же ключом и телом вернёт прежний результат.');
const cursor = z.string().max(4000); // при сортировке по названию курсор содержит его целиком
const limit = z.coerce.number().int().min(1).max(LIMITS.maxPage);
const title = z.string().trim().min(1).max(300);
const isoTime = z.iso.datetime({ offset: true });
const value = z.union([z.string().max(200_000), z.number(), z.boolean(), z.array(z.string().max(200)).max(50), z.null()]);
const fields = z.record(z.string().min(1).max(60), value);
const link = z.strictObject({ relation: z.string().min(1).max(60), toId: id });
const sourceInput = z.strictObject({
  source: z.string().trim().min(1).max(120).describe('Имя источника, одинаковое при каждом импорте'),
  externalId: z.string().min(1).max(300).optional().describe('Устойчивый ID записи в источнике. Без него повторный импорт создаст новый объект'),
  url: z.url({ protocol: /^https?$/ }).max(2000).optional(), revision: z.string().max(200).optional(),
  fetchedAt: isoTime.describe('Когда запись получена из источника'),
});
export const filters = z.strictObject({
  types: z.array(z.string().max(60)).min(1).max(20).optional(),
  ids: z.array(id).min(1).max(100).optional(),
  assigneeId: id.optional(),
  status: z.array(z.string().max(60)).min(1).max(20).optional(),
  relatedTo: id.optional().describe('Объекты, связанные с этим ID в любую сторону'),
});
export type Filters = z.infer<typeof filters>;

// ---------- Запись ----------
const target = { requestId, objectId: id, baseVersion: z.number().int().min(1).describe('Версия, которую вы читали') };
export const operation = z.discriminatedUnion('op', [
  z.strictObject({ requestId, op: z.literal('create'), object: z.strictObject({
    type: z.string().min(1).max(60), title, fields: fields.default({}),
    links: z.array(link).max(50).optional(), sources: z.array(sourceInput).max(5).optional(),
  }) }),
  z.strictObject({ ...target, op: z.literal('patch'), patch: z.strictObject({ title: title.optional(), fields: fields.optional() }) }),
  z.strictObject({ ...target, op: z.literal('link'), relation: z.string().min(1).max(60), toId: id }),
  z.strictObject({ ...target, op: z.literal('unlink'), relation: z.string().min(1).max(60), toId: id }),
  z.strictObject({ ...target, op: z.literal('dispatch'), nodeId: id.nullable().describe('ID ноды, auto для подбора или null для снятия назначения') }),
  z.strictObject({ ...target, op: z.literal('work'), nodeId: id, status: z.enum(['doing', 'done', 'blocked']), result: z.string().trim().min(1).max(200_000).optional(),
    lease: z.literal(true).optional().describe('Для повторяемой текстовой работы в группе. Обновляйте heartbeat.claim каждые 25 секунд.') }),
  z.strictObject({ ...target, op: z.literal('delete') }),
  z.strictObject({ requestId, op: z.literal('source_check'), objectId: id, source: z.string().min(1).max(120),
    ok: z.boolean(), reason: z.string().max(300).optional() })
    .describe('Отметить результат проверки источника. ok=false сохраняет последнюю версию и помечает её непроверенной'),
]);
export type Operation = z.infer<typeof operation>;
export const operations = z.array(operation).min(1).max(LIMITS.batch);

// ---------- Ответы ----------
const time = z.iso.datetime();
export const errorBody = z.object({ code: z.string(), message: z.string(), traceId: z.string(), details: z.record(z.string(), z.unknown()) });
const errorResponse = z.object({ error: errorBody });
const source = z.object({ source: z.string(), externalId: z.string().nullable(), url: z.string().nullable(), revision: z.string().nullable(),
  fetchedAt: time, checkedAt: time, status: z.enum(['ok', 'unverified']), reason: z.string().nullable(), trusted: z.boolean() });
const card = z.object({ id, projectId: id, type: z.string(), title: z.string(), fields, version: z.number().int(), updatedAt: time, updatedBy: id });
const neighbour = z.object({ relation: z.string(), toId: id, type: z.string(), title: z.string() });
const file = z.object({ mime: z.string(), size: z.number(), status: z.enum(['pending', 'processing', 'ready', 'failed']),
  reason: z.string().nullable(), pageCount: z.number().nullable() });
export const objectDto = card.extend({ links: z.array(neighbour), incoming: z.array(z.object({ relation: z.string(), fromId: id, type: z.string(), title: z.string() })),
  chatScope: z.object({materialId:id.optional(), previousId:id.optional(), unavailable:z.boolean().optional()}).optional()
    .describe('Исходные связи вопроса Инфобота. При их изменении запрос требует повторной отправки.'),
  schemaVersion: z.number().int(), createdAt: time, sources: z.array(source), file: file.nullable() });
const searchItem = z.object({ id, projectId: id, projectName: z.string(), type: z.string(), title: z.string(), version: z.number().int(), snippet: z.string(),
  match: z.array(z.enum(['exact', 'words', 'meaning'])), updatedAt: time,
  source: z.object({ objectId: id, section: z.string().nullable(), page: z.number().nullable(), name: z.string().nullable(), url: z.string().nullable(),
    checkedAt: time.nullable(), status: z.enum(['ok', 'unverified']).nullable() }) });
const fieldDef = z.object({
  type: z.enum(['text', 'markdown', 'enum', 'date', 'datetime', 'member', 'url', 'number', 'boolean', 'tags']), label: z.string(),
  description: z.string().optional(), required: z.boolean().optional(), default: value.optional(), readOnly: z.boolean().optional(),
  options: z.array(z.object({ value: z.string(), label: z.string() })).optional() });
export const typeDef = z.object({ label: z.string(), description: z.string(), fields: z.record(z.string(), fieldDef),
  relations: z.record(z.string(), z.object({ label: z.string(), to: z.array(z.string()) })), ownerOnly: z.boolean().optional() });
export type FieldDef = z.infer<typeof fieldDef>;
export type TypeDef = z.infer<typeof typeDef>;
export const viewDef = z.object({ id: z.string(), title: z.string(), layout: z.enum(['wiki', 'list', 'kanban', 'catalog']),
  types: z.array(z.string()), sort: z.string(), groupBy: z.string().optional() });
export type ViewDef = z.infer<typeof viewDef>;
const schemaResponse = typeDef.extend({ type: z.string(), version: z.number().int() });
const role = z.enum(['owner', 'member']);
export const appearance = { name:z.string().trim().min(1).max(120), description:z.string().max(2000), icon:z.string().regex(/^[0-9][0-4]$/) };
const project = z.object({ description:z.string().optional(), people:z.number().optional(), tasks:z.number().optional(), seq:z.number().optional(), unread:z.number().optional(), id, name: z.string(), icon: z.string(), updatedAt: time, role, demo: z.boolean() });
const member = z.object({ memberId: id, displayName: z.string(), avatarUrl: z.string().nullable(), role });
const invite = z.object({ inviteId: id, url: z.string(), expiresAt: time });
export const manifest = z.object({
  infobotNodeId: id.optional().describe('Нода Инфобота в проекте с подключённым чатом'),
  projectId: id, icon:z.string().optional(), description:z.string().optional(), name: z.string(), demo: z.boolean(), preset: z.string().nullable(), selfMemberId: id, role, permissions: z.array(z.string()),
  schemaVersion: z.number().int(), types: z.array(z.object({ type: z.string(), label: z.string(), description: z.string(), count: z.number(), fields: z.array(z.string()) })),
  views: z.array(viewDef), skills: z.array(z.object({ id, title: z.string(), purpose: z.string().nullable() })),
  trustedSources: z.array(z.string()), operations: z.array(z.string()), limits: z.record(z.string(), z.number()), cursor: z.string(),
});
const opError = errorBody;
export const mutationResults = z.object({ results: z.array(z.union([
  z.object({ requestId, ok: z.literal(true), objectId: id, version: z.number().int(), eventId: id.nullable() }),
  z.object({ requestId, ok: z.literal(false), status: z.number().int(), error: opError }),
])) });
const change = z.object({ eventId: id, objectId: id, type: z.string(), kind: z.enum(['created', 'updated', 'added', 'removed', 'deleted']),
  version: z.number().int(), actorId: id, channel: z.enum(['web', 'mcp', 'system']), at: time,
  object: card.optional(), patch: z.record(z.string(), z.unknown()).optional().describe('Только изменённые поля. Если объекта нет в вашей выборке, запросите карточку по objectId') });
export const syncResponse = z.object({ changes: z.array(change), nextCursor: z.string(), hasMore: z.boolean() });
const activityItem = z.object({ eventId: id, at: time, kind: z.string(), channel: z.enum(['web', 'mcp', 'system']),
  actor: z.object({ memberId: id, displayName: z.string() }), summary: z.string(),
  object: z.object({ id, type: z.string(), title: z.string(), deleted: z.boolean() }).nullable(),
  changes: z.array(z.object({ path: z.string(), from: z.unknown(), to: z.unknown() })) });
export const queryRequest = z.strictObject({
  projectId: id.optional(), mode: z.enum(['search', 'list']), text: z.string().trim().min(1).max(1000).optional(),
  view: z.string().max(60).optional(), filters: filters.optional(),
  sort: z.enum(['updated', 'title', 'due', 'created']).optional(), cursor: cursor.optional(), limit: limit.optional(),
});
export type QueryRequest = z.infer<typeof queryRequest>;
export const queryResponse = z.object({ items: z.array(z.union([searchItem, card])), nextCursor: z.string().nullable(),
  degraded: z.boolean().optional(), reason: z.string().optional(),
  weak: z.boolean().optional().describe('Совпадения слабые: ответа на вопрос, скорее всего, нет'), indexing: z.number().optional(), syncCursor: z.string().optional() });
export const queueParams = z.strictObject({ nodeId: id.optional(), cursor: id.optional(), limit: limit.optional(),
  status: z.enum(['todo','doing','blocked','done','open']).optional() });
export const contextBudget = z.number().int().min(8000).max(64000)
  .describe('Один пакет заданного размера в символах JSON, без курсора. Порядок материалов — задача, нода, проект.');
export const contextParams = z.strictObject({ taskId: id.optional(), cursor: id.optional(), limit: limit.optional(),
  budget: z.coerce.number().pipe(contextBudget).optional() });
export const heartbeatInput = z.strictObject({
  kind: z.enum(['worker', 'nano']), state: z.enum(['idle', 'busy', 'error', 'stopped']),
  claim: z.strictObject({ taskId: z.uuid(), version: z.number().int().positive() }).optional(),
});
const connection = heartbeatInput.omit({ claim:true }).extend({
  memberId: id, seenAt: time,
  online: z.boolean().describe('Был сигнал за последние 90 секунд и исполнитель не остановлен'),
}).nullable();
const runTitle = z.string().trim().min(1).max(160);
const brief = z.string().trim().max(4000);
const assignment = z.strictObject({ title: runTitle, description: brief.optional(), nodeId: z.union([z.literal('auto'), z.uuid().toLowerCase()]) });
export const runInput = z.strictObject({
  requestId, sourceId: z.uuid().toLowerCase().optional(), title: runTitle, brief: brief.optional(),
  materialIds: z.array(z.uuid().toLowerCase()).max(12).optional().describe('Материалы для всех поручений, например отчёты Jira или результаты предыдущих запусков'),
  tasks: z.array(assignment).min(2).max(12), synthesis: assignment.optional(),
});
export const runControl = z.strictObject({ requestId, action: z.enum(['cancel','retry']), taskId: z.uuid().toLowerCase().optional() });
export const runParams = z.strictObject({ sourceId: z.uuid().optional(), cursor: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(50).optional() });
export const runDto = z.object({
  id, title, brief, sourceId: id, sourceTitle: z.string().nullable(), createdAt: time,
  status: z.enum(['todo','doing','done','blocked','cancelled']),
  tasks: z.array(z.object({ id, title, description:z.string(), result:z.string().nullable(),
    status:z.enum(['todo','doing','done','blocked','waiting','cancelled','deleted']),
    version:z.number().int(), nodeId:id.nullable(), nodeTitle:z.string().nullable(),
    automatic:z.boolean(), attempts:z.number().int(), synthesis:z.boolean() })),
});
const fileResponse = file.extend({ id, title: z.string(), version: z.number().int(), text: z.string().nullable(), page: z.number().nullable(),
  nextPage: z.number().nullable(), explanation: z.string().nullable(), downloadUrl: z.string().optional() });
const user = z.object({ id, name: z.string(), login: z.string() });
const ok = z.object({ ok: z.literal(true) });
const login = z.string().trim().toLowerCase().min(3).max(120);
const password = z.string().min(10).max(200);
const newAccount = { name: z.string().trim().min(1).max(120), login, password };

// ---------- HTTP ----------
export type Endpoint = { summary: string; public?: boolean; query?: z.ZodObject; body?: z.ZodType; response: z.ZodType };
const P = '/projects/{projectId}';
export const endpoints = {
  ...jiraEndpoints,
  [`POST ${P}/runs`]: { summary:'Распределить поручения по нодам и запланировать общий итог', body:runInput, response:runDto },
  [`GET ${P}/runs`]: { summary:'Совместная работа над проектом или материалом', query:runParams,
    response:z.object({items:z.array(runDto),nextCursor:id.nullable()}) },
  [`GET ${P}/runs/{id}`]: { summary:'Прогресс совместной работы', response:runDto },
  [`POST ${P}/runs/{id}/control`]: { summary:'Остановить работу или повторить заблокированные поручения', body:runControl, response:runDto },
  'GET /auth/providers': { summary: 'Доступные способы входа через внешние сервисы', public: true,
    response: z.object({ providers: z.array(z.enum(['github', 'google'])) }) },
  'POST /auth/signup': { summary: 'Создать личную учётную запись', public: true,
    body: z.strictObject(newAccount), response: z.object({ user }) },
  'POST /auth/register': { summary: 'Создать учётную запись по действующему приглашению. Приглашение не расходуется', public: true,
    body: z.strictObject({ token: z.string().max(200), ...newAccount }), response: z.object({ user }) },
  'POST /auth/login': { summary: 'Войти', public: true, body: z.strictObject({ login, password: z.string().max(200) }), response: z.object({ user }) },
  'POST /auth/logout': { summary: 'Выйти', response: ok },
  'GET /me': { summary: 'Текущий человек и подключённые клиенты', response: z.object({ user, mcpUrl: z.string(),
    connections: z.array(z.object({ id, name: z.string(), createdAt: time, lastUsedAt: time.nullable() })) }) },
  'DELETE /me/connections/{id}': { summary: 'Отключить MCP-клиент', response: ok },
  [`PUT ${P}/appearance`]: { summary:'Изменить проект',body:z.strictObject(appearance),response:ok },
  [`POST ${P}/seen`]: { summary:'Прочитать события',body:z.strictObject({seq:z.number().int().min(0).max(2147483647)}),response:ok },
  [`POST ${P}/revoke-shared`]: { summary:'Отозвать все общие ссылки',response:ok },
  'GET /projects': { summary: 'Доступные проекты', query: z.strictObject({ cursor: cursor.optional(), limit: limit.optional() }),
    response: z.object({ items: z.array(project), nextCursor: z.string().nullable() }) },
  'POST /projects': { summary: 'Создать проект', body: z.strictObject({ name: appearance.name, description:appearance.description.optional(), icon:appearance.icon.optional(), preset: z.enum(['osp']).optional(), requestId }), response: project },
  [`GET ${P}/manifest`]: { summary: 'Краткая карта проекта', response: manifest },
  [`GET ${P}/schema/{type}`]: { summary: 'Описание типа', response: schemaResponse },
  [`PUT ${P}/schema/{type}`]: { summary: 'Расширить тип: новые поля, варианты и связи (владелец)', body: typeDef, response: schemaResponse },
  [`PUT ${P}/trusted-sources`]: { summary: 'Задать доверенные источники (владелец)', body: z.strictObject({ sources: z.array(z.string().trim().min(1).max(120)).max(50) }), response: ok },
  [`GET ${P}/members`]: { summary: 'Участники', response: z.object({ items: z.array(member), nextCursor: z.null() }) },
  [`DELETE ${P}/members/{id}`]: { summary: 'Отозвать доступ (владелец)', response: ok },
  [`POST ${P}/invites`]: { summary: 'Создать приглашение (владелец)', body: z.strictObject({ requestId, shared:z.boolean().optional() }), response: invite },
  [`DELETE ${P}/invites/{id}`]: { summary: 'Отозвать ссылку (владелец)', response: ok },
  'POST /invites/preview': { summary: 'Посмотреть приглашение, не расходуя его', public: true, body: z.strictObject({ token: z.string().max(200) }),
    response: z.object({ projectName: z.string(), invitedBy: z.string(), expiresAt: time }) },
  'POST /invites/accept': { summary: 'Вступить в проект', body: z.strictObject({ token: z.string().max(200) }), response: z.object({ projectId: id, memberId: id }) },
  'POST /query': { summary: 'Поиск по смыслу и структурные списки', body: queryRequest, response: queryResponse },
  [`GET ${P}/nodes`]: { summary: 'Профили нод, подключение и нагрузка', query: z.strictObject({ cursor: id.optional(), limit: limit.optional() }),
    response: z.object({ items: z.array(card.extend({ pending: z.number(), running: z.number(), materials: z.number(), connection })), nextCursor: id.nullable() }) },
  [`GET ${P}/nodes/{id}/status`]: { summary: 'Состояние профиля и последний сигнал исполнителя',
    response: z.object({ active: z.boolean(), connection }) },
  [`POST ${P}/nodes/{id}/heartbeat`]: { summary: 'Сообщить о состоянии исполнителя от имени участника',
    body: heartbeatInput, response: z.object({ active: z.boolean() }) },
  [`GET ${P}/queue`]: { summary: 'Очередь задач по нодам', query: queueParams,
    response: z.object({ items: z.array(card.extend({ nodeId: id.nullable(), nodeTitle: z.string().nullable() })), nextCursor: id.nullable() }) },
  [`GET ${P}/nodes/{id}/context`]: { summary: 'Профиль, общие и прикреплённые материалы ноды и её задачи',
    query: contextParams,
    response: z.object({ node: card, task: card.nullable(), items: z.array(card.extend({ scope: z.enum(['shared','node','task']),
      fileStatus: z.string().nullable(), excerpt: z.string().nullable() })), nextCursor: id.nullable(),
      coverage: z.object({ budget: z.number(), omitted: z.number(), shortened: z.array(id), requiredResults: z.number().optional() }).optional() }) },
  [`GET ${P}/graph`]: { summary: 'Объекты, связи и ID источников ответов для графа проекта',
    response: z.object({ items: z.array(z.object({ id, type: z.string(), title, links: z.array(link), sources: z.array(id) })) }) },
  [`GET ${P}/objects/{id}`]: { summary: 'Карточка целиком', response: objectDto },
  [`POST ${P}/mutations`]: { summary: 'Пакет изменений. С локальными ссылками $1, $2 на предыдущие create — одна транзакция, иначе изменения независимы.', body: z.strictObject({ operations }), response: mutationResults },
  [`POST ${P}/sync`]: { summary: 'Изменения с курсора', body: z.strictObject({ cursor, filters: filters.optional(), limit: limit.optional() }), response: syncResponse },
  [`GET ${P}/activity`]: { summary: 'История, новые события сверху', query: z.strictObject({ cursor: cursor.optional(), objectId: id.optional(), limit: limit.optional() }),
    response: z.object({ items: z.array(activityItem), nextCursor: z.string().nullable() }) },
  [`POST ${P}/files/prepare`]: { summary: 'Получить короткоживущую ссылку для загрузки (PUT)',
    body: z.strictObject({ name: z.string().trim().min(1).max(200), mime: z.string().max(100), size: z.number().int().min(1).max(LIMITS.fileBytes), requestId }),
    response: z.object({ uploadId: id, url: z.string(), expiresAt: time }) },
  [`POST ${P}/files/complete`]: { summary: 'Завершить загрузку', body: z.strictObject({ uploadId: id, requestId }), response: z.object({ fileId: id, status: file.shape.status }) },
  [`GET ${P}/files/{id}`]: { summary: 'Метаданные, текст страницы и временная ссылка',
    query: z.strictObject({ page: z.coerce.number().int().min(1).optional(), download: z.enum(['1']).optional() }), response: fileResponse },
  [`POST ${P}/files/{id}/retry`]: { summary: 'Повторить обработку файла', response: ok },
} satisfies Record<string, Endpoint>;
export type EndpointKey = keyof typeof endpoints & string;

export function openapi() {
  const json = (schema: z.ZodType, io: 'input' | 'output') => {
    const { $schema: _, ...rest } = z.toJSONSchema(schema, { io, unrepresentable: 'any' }) as Record<string, unknown>;
    return { content: { 'application/json': { schema: rest } } };
  };
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [key, e] of Object.entries(endpoints) as [string, Endpoint][]) {
    const [method, path] = key.split(' ');
    const params = [...path.matchAll(/\{(\w+)\}/g)].map(m => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } }));
    const query = Object.keys(e.query?.shape ?? {}).map(name => ({ name, in: 'query', required: false, schema: { type: 'string' } }));
    (paths[path] ??= {})[method.toLowerCase()] = {
      summary: e.summary, ...(e.public ? { security: [] } : {}), parameters: [...params, ...query],
      ...(e.body ? { requestBody: { required: true, ...json(e.body, 'input') } } : {}),
      responses: { 200: { description: 'OK', ...json(e.response, 'output') }, default: { description: 'Ошибка', ...json(errorResponse, 'output') } },
    };
  }
  return { openapi: '3.1.0', info: { title: 'Физтех.Замысел', version: '1.0.0' }, servers: [{ url: '/api/v1' }],
    components: { securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: 'zamysel_session' } } }, security: [{ session: [] }], paths };
}
