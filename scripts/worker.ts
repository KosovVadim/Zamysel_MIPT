// Отдельный процесс для текстовых задач. Адрес модели и вход задаёт оператор, не карточка проекта.
import { request as httpsRequest } from 'node:https';
import { checkServerIdentity } from 'node:tls';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { parseArgs, parseEnv } from 'node:util';
import { readFile } from 'node:fs/promises';
import { checkTask, draft, ModelError } from './worker-model.ts';
import { z } from 'zod';
import { endpoints, mutationResults, type heartbeatInput } from '../src/contract.ts';

const local = (url: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
const config = z.object({
  PUBLIC_URL: z.url().default('http://localhost:3000'),
  WORKER_FORMAT: z.enum(['text', 'plan', 'brief']).default('text'),
  WORKER_CONTEXT_CHARS: z.coerce.number().int().min(8000).max(64000).default(64000),
  WORKER_RAILWAY_TLS: z.enum(['0', '1']).default('0'),
  WORKER_PROJECT: z.uuid().toLowerCase(), WORKER_NODE: z.uuid().toLowerCase(),
  WORKER_LOGIN: z.string().trim().min(1), WORKER_PASSWORD: z.string().min(1),
  WORKER_MODEL_URL: z.url(), WORKER_MODEL: z.string().trim().min(1),
});
const queueSchema = endpoints['GET /projects/{projectId}/queue'].response;
const packetSchema = endpoints['GET /projects/{projectId}/nodes/{id}/context'].response;
const heartbeatSchema = endpoints['POST /projects/{projectId}/nodes/{id}/heartbeat'].response;
const statusSchema = endpoints['GET /projects/{projectId}/nodes/{id}/status'].response;
type State = z.infer<typeof heartbeatInput>['state'];

// Small local models spend a large part of their window on UUIDs and metadata.
// Keep the full assignment, then profile and versioned sources in priority order.
export function briefContext(packet: z.infer<typeof packetSchema>) {
  const task = packet.task!;
  const context = {
    task: [task.title, task.fields.description].filter(Boolean).join(' — '),
    node: [packet.node.fields.instructions, packet.node.fields.memory].filter(Boolean).join(' '),
    items: [] as string[],
    omitted: (packet.coverage?.omitted ?? 0) + packet.items.length,
  };
  const maxBytes = 1450;
  if (Buffer.byteLength(JSON.stringify(context)) > maxBytes)
    throw new ModelError('Для краткого ответа сократите задание и память ноды или выберите формат text.');
  for (const item of packet.items) {
    const f = item.fields;
    const source = item.title + ' v' + item.version + ' — ' +
      [f.result, f.body, f.summary, f.description, item.excerpt].filter(Boolean).join(' ');
    context.items.push(source);
    if (Buffer.byteLength(JSON.stringify(context)) > maxBytes) { context.items.pop(); break; }
    context.omitted--;
  }
  if (context.items.length < (packet.coverage?.requiredResults ?? 0))
    throw new ModelError('Для общего итога нужны все ответы. Выберите формат text или сократите результаты.');
  if (context.omitted && !context.items.length)
    throw new ModelError('Первый материал слишком длинный для краткого ответа. Выберите формат text или сократите источник.');
  return JSON.stringify(context);
}

class ApiFailure extends Error {
  status: number;
  constructor(status: number) {
    super(({ 0: 'Не удалось связаться с сервером проекта.', 401: 'Проверьте логин и пароль исполнителя.',
      403: 'Сверьте PUBLIC_URL с адресом сервера.', 404: 'Проверьте проект, ноду и права участника.',
      429: 'Слишком много запросов.' } as Record<number, string>)[status] ?? 'Ошибка API ' + status);
    this.status = status;
  }
}
const transient = (e: unknown) => e instanceof ApiFailure && (!e.status || e.status === 429 || e.status >= 500);

// On the Nano uplink TLS stalls during SNI negotiation with this Railway edge.
// Keep normal CA validation and check the full DNS name against the certificate.
// Never follow redirects with the worker credentials.
const railwayOrigin = 'https://zamysel-production.up.railway.app';
async function railwayRequest(url: string, init: { method: string; signal: AbortSignal; headers: Record<string,string>; body?: string }) {
  const target = new URL(url);
  if (target.origin !== railwayOrigin) throw new Error('Проверьте адрес сервера Railway.');
  return new Promise<Response>((resolve, reject) => {
    const req = httpsRequest(target, {
      method: init.method, headers: init.headers, signal: init.signal, servername: '', rejectUnauthorized: true,
      checkServerIdentity: (_, cert) => checkServerIdentity(target.hostname, cert),
    }, response => {
      const chunks: Buffer[] = [];
      response.on('error', reject);
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        const headers = new Headers();
        for (const cookie of response.headers['set-cookie'] ?? []) headers.append('set-cookie', cookie);
        try {
          resolve(new Response(chunks.length ? Buffer.concat(chunks) : null, { status: response.statusCode, headers }));
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.end(init.body);
  });
}

export async function worker(env: NodeJS.ProcessEnv, watch = false, signal?: AbortSignal, check = false) {
  if (check && watch) throw new Error('Выберите один режим запуска, --watch или --check.');
  const values = config.safeParse(env);
  if (!values.success) throw new Error('Проверьте настройки ' + values.error.issues.map(i => i.path.join('.')).join(', '));
  const options = values.data;
  const server = new URL(options.PUBLIC_URL), model = new URL(options.WORKER_MODEL_URL);
  if ([server, model].some(u => u.username || u.password || u.search || u.hash) || server.pathname !== '/')
    throw new Error('Укажите PUBLIC_URL без пути и оба адреса без учётных данных, параметров и фрагмента.');
  if (!local(model) || !['http:', 'https:'].includes(model.protocol)) throw new Error('Модель должна работать на localhost.');
  if (server.protocol !== 'https:' && !(local(server) && server.protocol === 'http:')) throw new Error('Для удалённого сервера нужен HTTPS.');
  if (options.WORKER_RAILWAY_TLS === '1' && server.origin !== railwayOrigin)
    throw new Error('Режим WORKER_RAILWAY_TLS разрешён только на основном сайте Замысла.');
  const transport = options.WORKER_RAILWAY_TLS === '1' ? railwayRequest : fetch;
  const project = '/projects/' + options.WORKER_PROJECT, nodeId = options.WORKER_NODE;
  const node = project + '/nodes/' + nodeId;
  let cookie = '', login: Promise<unknown> | undefined;
  async function request(path: string, body?: object) {
    const response = await transport(server.origin + '/api/v1' + path, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { origin: server.origin, cookie, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    }).catch(() => { throw new ApiFailure(0); });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new ApiFailure(response.status);
    }
    if (path === '/auth/login') {
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? '';
      if (!cookie) throw new Error('Не удалось открыть сессию.');
    }
    return response.json().catch(() => { throw new ApiFailure(0); });
  }
  // Опрос и отправка сигнала могут одновременно обнаружить истёкшую сессию.
  async function authorized(path: string, body?: object) {
    const signIn = () => login ??= request('/auth/login', {
      login: options.WORKER_LOGIN, password: options.WORKER_PASSWORD,
    }).finally(() => { login = undefined; });
    if (!cookie) await signIn();
    const sent = cookie;
    try { return await request(path, body); }
    catch (e) {
      if (!(e instanceof ApiFailure) || e.status !== 401) throw e;
      if (cookie === sent) cookie = '';
      if (!cookie) await signIn();
      return request(path, body);
    }
  }
  // Запрос сохраняет requestId на всех повторах, в том числе при утере ответа после записи.
  async function api(path: string, body?: object) {
    for (let attempt = 0;; attempt++) {
      try { return await authorized(path, body); }
      catch (e) {
        if (!transient(e) || signal?.aborted || (!watch && (!body || attempt > 0))) throw e;
        const ms = e instanceof ApiFailure && e.status === 429 ? 60_000 : Math.min(30_000, 1000 * 2 ** attempt);
        console.warn('Связь с проектом прервана. Повтор через ' + ms / 1000 + ' с.');
        await wait(ms, undefined, { signal });
      }
    }
  }

  let state: State = 'idle', sending: Promise<void> | undefined, timer: NodeJS.Timeout | undefined;
  let legacy = false;
  let leases = false, claim: {taskId:string; version:number} | undefined;
  const heartbeat = async () => {
    const result = await authorized(node + '/heartbeat', { kind: 'worker', state, claim:state==='busy' ? claim : undefined });
    heartbeatSchema.parse(result);
  };
  // Сбой индикации не должен прерывать запись результата. Сигналы отправляем строго по очереди.
  async function report(next: State) {
    state = next;
    if (legacy) return;
    if (sending) await sending;
    sending = heartbeat().catch(() => { if (next !== 'stopped') console.warn('Не удалось обновить статус исполнителя.'); });
    await sending;
    sending = undefined;
  }
  async function active() {
    try { return statusSchema.parse(await api(node + '/status')).active; }
    catch (e) {
      if (!(e instanceof ApiFailure) || e.status !== 404) throw e;
      // Сервер до миграции 006. Проверяем существование ноды и активность по старому контракту.
      const packet = packetSchema.parse(await api(node + '/context?limit=1'));
      if (packet.node.id !== nodeId || packet.node.projectId !== options.WORKER_PROJECT) throw new Error('Неверный профиль ноды.');
      legacy = true;
      return packet.node.fields.state === 'active';
    }
  }

  async function work(objectId: string, baseVersion: number, status: 'doing' | 'done' | 'blocked', result?: string) {
    const body = { operations: [{ op: 'work', requestId: randomUUID(), objectId, nodeId, baseVersion, status, result,
      ...(leases && status==='doing' && {lease:true}) }] };
    const [r] = mutationResults.parse(await api(project + '/mutations', body)).results;
    if (!r || r.requestId !== body.operations[0].requestId || (r.ok && r.objectId !== objectId)) throw new Error('Ответ не соответствует операции.');
    if (!r.ok && ['VERSION_CONFLICT', 'NO_NODE', 'NOT_ASSIGNED', 'TASK_STATE'].includes(r.error.code)) return null;
    if (!r.ok) throw new Error('Сервер отклонил изменение задачи. Проверьте права исполнителя.');
    return r.version;
  }
  const queue = async () => queueSchema.parse(await api(project + '/queue?status=todo&limit=1&nodeId=' + nodeId));
  async function step() {
    const { items: [task] } = await queue();
    if (!task) return 'idle';
    if (task.nodeId !== nodeId || task.projectId !== options.WORKER_PROJECT || task.type !== 'task') throw new Error('Чужая задача в очереди.');
    const version = await work(task.id, task.version, 'doing');
    if (!version) return 'idle';
    if (leases) claim = {taskId:task.id,version};
    await report('busy');
    let result: string;
    try {
      const url = node + '/context?limit=100&taskId=' + task.id + (legacy ? '' : '&budget=' + options.WORKER_CONTEXT_CHARS);
      const packet = packetSchema.parse(await api(url));
      if (packet.task?.id !== task.id || packet.task.version !== version || packet.node.id !== nodeId ||
          [packet.node, packet.task, ...packet.items].some(item => item.projectId !== options.WORKER_PROJECT) ||
          new Set(packet.items.map(item => item.id)).size !== packet.items.length)
        throw new ModelError('Контекст не соответствует назначенной задаче.');
      if (packet.coverage?.shortened.includes(task.id)) {
        // Проверяем описание целиком. Запрещённая операция могла быть в обрезанной части.
        const full = endpoints['GET /projects/{projectId}/objects/{id}'].response.parse(await api(project + '/objects/' + task.id));
        if (full.projectId !== task.projectId || full.id !== task.id || full.version !== version ||
          full.fields.description !== packet.task.fields.description)
          throw new ModelError('Описание задачи не помещается в контекст или изменилось. Сократите его или увеличьте WORKER_CONTEXT_CHARS.');
      }
      checkTask(packet.task.title + '\n' + (packet.task.fields.description ?? ''));
      const required = packet.coverage?.requiredResults ?? 0;
      if (packet.items.length < required || packet.items.slice(0,required).some(i =>
          !i.fields.result || packet.coverage?.shortened.includes(i.id)))
        throw new ModelError('Для общего итога нужны все результаты. Увеличьте WORKER_CONTEXT_CHARS или сократите ответы.');
      const json = JSON.stringify(packet);
      if (packet.nextCursor || json.length > options.WORKER_CONTEXT_CHARS) {
        throw new ModelError('Контекст превышает лимит локальной модели. Уточните набор материалов или передайте задачу MCP-клиенту.');
      }
      const input = options.WORKER_FORMAT === 'brief' ? briefContext(packet) : json;
      result = await draft(model, options.WORKER_MODEL, input, options.WORKER_FORMAT);
    } catch (error) {
      const reason = error instanceof ModelError ? error.message :
        'Локальный исполнитель не получил ответ. Проверьте доступность модели и контекст задачи.';
      return await work(task.id, version, 'blocked', reason) ? 'blocked' : 'idle';
    }
    // Версия защищает правки человека и переназначение во время ответа модели.
    return await work(task.id, version, 'done', result) ? 'done' : 'idle';
  }

  try {
    const projectInfo = endpoints['GET /projects/{projectId}/manifest'].response.parse(await api(project + '/manifest'));
    leases = !!projectInfo.limits.runLeaseSeconds;
    if (projectInfo.infobotNodeId === nodeId)
      throw new Error('Эту ноду обслуживает агент Инфобота. Выберите отдельную ноду для локального исполнителя.');
    let enabled = await active();
    if (check) {
      await queue();
      // В модель отправляем только синтетический пример, без текста и идентификаторов проекта.
      try {
        await draft(model, options.WORKER_MODEL, '{"task":{"title":"Ответь одним словом ОК"},"node":{},"items":[]}', options.WORKER_FORMAT === 'brief' ? 'brief' : 'text');
      } catch {
        throw new Error('Проект, нода и очередь доступны. Модель не ответила корректно. Проверьте WORKER_MODEL_URL и WORKER_MODEL.');
      }
      return 'Вход, нода, очередь и ответ модели проверены. ' + (enabled ? 'Профиль активен.' : 'Профиль на паузе.') +
        (legacy ? ' Сервер не поддерживает сигналы исполнителя.' : '');
    }
    await report('idle');
    if (!legacy) timer = setInterval(() => { if (!sending) void report(state); }, 25_000);
    do {
      const status = enabled ? await step() : 'idle';
      if (!watch) return status;
      const next = status === 'blocked' ? 'error' : 'idle';
      if (state !== next) await report(next);
      if (status !== 'idle') console.log(status);
      await wait(status === 'done' ? 1000 : 10_000, undefined, { signal }).catch(() => {});
      if (signal?.aborted) break;
      enabled = await active();
    } while (!signal?.aborted);
  } finally {
    if (timer) { clearInterval(timer); await report('stopped'); }
    if (cookie) await request('/auth/logout', {}).catch(() => {});
  }
}

// Файлы читаются раздельно. Пустое поле не должно унаследовать пароль соседней ноды.
export async function workerProfiles(paths:string[]) {
  const profiles = await Promise.all(paths.map(async (path,index) => {
    const raw = parseEnv(await readFile(path,'utf8'));
    const parsed = config.safeParse(raw);
    if (!parsed.success) throw new Error('Профиль ' + (index+1) + '. Проверьте поля ' + parsed.error.issues.map(i=>i.path.join('.')).join(', '));
    return {...parsed.data, WORKER_CONTEXT_CHARS:String(parsed.data.WORKER_CONTEXT_CHARS)};
  }));
  if (new Set(profiles.map(p => p.WORKER_NODE)).size !== profiles.length)
    throw new Error('Для каждого исполнителя нужна своя нода.');
  if (new Set(profiles.map(p => new URL(p.PUBLIC_URL).origin + '/' + p.WORKER_PROJECT)).size !== 1)
    throw new Error('Выберите профили одного проекта на одном сервере.');
  return profiles;
}

if (import.meta.main) {
  const stop = new AbortController();
  for (const event of ['SIGINT','SIGTERM']) process.once(event, () => stop.abort());
  try {
    const { values } = parseArgs({ options: { watch: { type: 'boolean' }, check: { type: 'boolean' },
      profile: { type:'string', multiple:true } } });
    const profiles = values.profile ? await workerProfiles(values.profile) : [process.env];
    await Promise.all(profiles.map(async env => {
      try {
        const result = await worker(env, values.watch, stop.signal, values.check);
        if (result) console.log(profiles.length>1 ? env.WORKER_NODE+' · '+result : result);
      } catch (e) {
        if (stop.signal.aborted) return;
        if (profiles.length===1) throw e;
        console.error(env.WORKER_NODE,'·',e instanceof z.ZodError ? 'Ответ сервера не соответствует контракту.' : (e as Error).message);
        process.exitCode = 1;
      }
    }));
  } catch (e) {
    if (!stop.signal.aborted) {
      console.error(e instanceof z.ZodError ? 'Ответ сервера не соответствует контракту.' : (e as Error).message);
      process.exitCode = 1;
    }
  }
}
