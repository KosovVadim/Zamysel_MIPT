// Отдельный процесс для текстовых задач. Адрес модели и вход задаёт оператор, не карточка проекта.
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { checkTask, draft, ModelError } from './worker-model.ts';
import { z } from 'zod';
import { endpoints, mutationResults } from '../src/contract.ts';

const local = (url: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
const config = z.object({
  PUBLIC_URL: z.url().default('http://localhost:3000'),
  WORKER_FORMAT: z.enum(['text', 'plan']).default('text'),
  WORKER_PROJECT: z.uuid().toLowerCase(), WORKER_NODE: z.uuid().toLowerCase(),
  WORKER_LOGIN: z.string().min(1), WORKER_PASSWORD: z.string().min(1),
  WORKER_MODEL_URL: z.url(), WORKER_MODEL: z.string().trim().min(1),
});
const queueSchema = endpoints['GET /projects/{projectId}/queue'].response;
const packetSchema = endpoints['GET /projects/{projectId}/nodes/{id}/context'].response;

export async function worker(env: NodeJS.ProcessEnv, watch = false, signal?: AbortSignal) {
  const values = config.safeParse(env);
  if (!values.success) throw new Error('Проверьте настройки ' + values.error.issues.map(i => i.path.join('.')).join(', '));
  const options = values.data;
  const server = new URL(options.PUBLIC_URL), model = new URL(options.WORKER_MODEL_URL);
  if (!local(model) || !['http:', 'https:'].includes(model.protocol)) throw new Error('Модель должна работать на localhost.');
  if (server.protocol !== 'https:' && !(local(server) && server.protocol === 'http:')) throw new Error('Для удалённого сервера нужен HTTPS.');
  const project = '/projects/' + options.WORKER_PROJECT, nodeId = options.WORKER_NODE;
  let cookie = '';
  async function api(path: string, body?: object) {
    const response = await fetch(server.origin + '/api/v1' + path, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { origin: server.origin, cookie, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw new Error('Ошибка API ' + response.status);
    if (path === '/auth/login') {
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? '';
      if (!cookie) throw new Error('Не удалось открыть сессию.');
    }
    return response.json();
  }
  async function work(objectId: string, baseVersion: number, status: 'doing' | 'done' | 'blocked', result?: string) {
    const body = { operations: [{ op: 'work', requestId: randomUUID(), objectId, nodeId, baseVersion, status, result }] };
    // После обрыва связи повторяем ровно тот же запрос.
    const save = () => api(project + '/mutations', body);
    const [r] = mutationResults.parse(await save().catch(save)).results;
    if (!r || r.requestId !== body.operations[0].requestId || (r.ok && r.objectId !== objectId)) throw new Error('Ответ не соответствует операции.');
    if (!r.ok && ['VERSION_CONFLICT', 'NO_NODE', 'NOT_ASSIGNED', 'TASK_STATE'].includes(r.error.code)) return null;
    if (!r.ok) throw new Error(r.error.message);
    return r.version;
  }
  async function step() {
    const { items: [task] } = queueSchema.parse(await api(project + '/queue?status=todo&limit=1&nodeId=' + nodeId));
    if (!task) return 'idle';
    if (task.nodeId !== nodeId || task.projectId !== options.WORKER_PROJECT || task.type !== 'task') throw new Error('Чужая задача в очереди.');
    const version = await work(task.id, task.version, 'doing');
    if (!version) return 'idle';
    let result: string;
    try {
      const url = project + '/nodes/' + nodeId + '/context?limit=100&taskId=' + task.id;
      const packet = packetSchema.parse(await api(url));
      if (packet.task?.id !== task.id || packet.task.version !== version || packet.node.id !== nodeId ||
          [packet.node, packet.task, ...packet.items].some(item => item.projectId !== options.WORKER_PROJECT) ||
          new Set(packet.items.map(item => item.id)).size !== packet.items.length)
        throw new ModelError('Контекст не соответствует назначенной задаче.');
      checkTask(packet.task.title + '\n' + (packet.task.fields.description ?? ''));
      if (packet.nextCursor || JSON.stringify(packet).length > 64000) {
        throw new ModelError('Контекст превышает лимит локальной модели. Уточните набор материалов или передайте задачу MCP-клиенту.');
      }
      result = await draft(model, options.WORKER_MODEL, JSON.stringify(packet), options.WORKER_FORMAT);
    } catch (error) {
      const reason = error instanceof ModelError ? error.message :
        'Локальный исполнитель не получил ответ. Проверьте доступность модели и контекст задачи.';
      return await work(task.id, version, 'blocked', reason) ? 'blocked' : 'idle';
    }
    // Версия защищает правки человека и переназначение во время ответа модели.
    return await work(task.id, version, 'done', result) ? 'done' : 'idle';
  }
  await api('/auth/login', { login: options.WORKER_LOGIN, password: options.WORKER_PASSWORD });
  try {
    do {
      const status = await step();
      if (!watch) return status;
      console.log(status);
      await wait(status === 'idle' ? 10000 : 1000, undefined, { signal }).catch(() => {});
    } while (!signal?.aborted);
  } finally { await api('/auth/logout', {}).catch(() => {}); }
}

if (import.meta.main) {
  const stop = new AbortController();
  for (const event of ['SIGINT','SIGTERM']) process.once(event, () => stop.abort());
  try {
    const result = await worker(process.env, process.argv.includes('--watch'), stop.signal);
    if (result) console.log(result);
  } catch (e) { console.error((e as Error).message); process.exitCode = 1; }
}
