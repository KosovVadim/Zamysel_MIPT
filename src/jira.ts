import { z } from 'zod';
import { isUuid, requireMember, requireOwner, type Ctx } from './access.ts';
import { Fault, notFound } from './contract.ts';
import type { Graph } from './graph.ts';
import { jiraDashboard, type JiraAction, type JiraJob } from './jira-contract.ts';

const local = (url: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
const invalidPanel = () => new Fault(502, 'JIRA_RESPONSE', 'Неожиданный ответ Jira AI Engineer. Проверьте адрес и версию панели.');
const unavailable = () => new Fault(502, 'JIRA_OFFLINE', 'Нет ответа от Jira AI Engineer. Перед повтором проверьте очередь в панели.');
const disconnected = () => new Fault(409, 'JIRA_CONFIG', 'Проверьте настройки подключения Jira AI Engineer на сервере Замысла.');

function panelError(status: number) {
  // Сообщения удалённого API и прокси могут содержать адреса, реквизиты или данные тикета.
  switch (status) {
    case 401: case 403: return new Fault(502, 'JIRA_LOGIN', 'Панель отклонила вход. Проверьте адрес панели и токен на сервере.');
    case 404: return notFound('Панель не нашла запрошенную ноду, сценарий, задачу или файл.');
    case 409: return new Fault(409, 'JIRA_CONFLICT', 'Панель не может выполнить действие. Обновите список и проверьте статус задачи, репозиторий и доступность ноды.');
    case 400: case 422: return new Fault(422, 'JIRA_INPUT', 'Проверьте выбранный сценарий, ключ Jira и параметры ноды.');
    default: return unavailable();
  }
}

function connect(url: URL, token: string) {
  // Сессия Fleet существует только в процессе сервера, независимо от сессий Замысла.
  let session = '', signingIn: Promise<string> | undefined;
  async function send(path: string, body?: object, cookie?: string) {
    return fetch(url.origin + '/api/' + path, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(25_000),
      headers: { origin: url.origin, 'content-type': 'application/json', ...(cookie && { cookie: 'jai_session=' + cookie }) },
      body: body && JSON.stringify(body),
    }).catch(() => { throw unavailable(); });
  }
  async function read(response: Response) {
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw panelError(response.status);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for await (const part of response.body ?? []) {
        size += part.length;
        if (size > 8 * 1024 * 1024) throw invalidPanel();
        chunks.push(part);
      }
    } catch (e) { throw e instanceof Fault ? e : unavailable(); }
    const raw = Buffer.concat(chunks).toString();
    if (raw.includes(token) || (session && raw.includes(session))) throw invalidPanel();
    return raw;
  }
  async function login() {
    const response = await send('login', { token });
    await read(response);
    const cookie = response.headers.get('set-cookie')?.match(/^jai_session=([\w-]{43})(?:;|$)/)?.[1];
    if (!cookie) throw invalidPanel();
    return session = cookie;
  }
  const authorize = () => session || (signingIn ??= login().finally(() => { signingIn = undefined; }));
  async function request(path: string, body?: object) {
    const sent = await authorize();
    let response = await send(path, body, sent);
    // В Fleet проверка сессии предшествует действию. Сетевые ошибки, таймауты и 5xx
    // не повторяем, иначе оплачиваемая задача могла бы попасть в очередь дважды.
    if (response.status === 401) {
      await response.body?.cancel().catch(() => {});
      if (session === sent) session = '';
      response = await send(path, body, await authorize());
    }
    return read(response);
  }
  function parse<T>(schema: z.ZodType<T>, raw: string) {
    try { return schema.parse(JSON.parse(raw)); }
    catch { throw invalidPanel(); }
  }
  return {
    dashboard: async (job?: string) => parse(jiraDashboard, await request('dashboard' + (job ? '?job=' + job : ''))),
    open: async () => parse(z.object({ code: z.string().regex(/^[\w-]{43}$/) }),
      await read(await send('login', { token, oneTime: true }))).code,
    async action(input: Exclude<JiraAction, { action: 'open' | 'import' }>) {
      switch (input.action) {
        case 'submit': {
          const { action, ...params } = input;
          return parse(z.object({ id: z.string().regex(/^[a-f0-9]{16}$/) }), await request('jobs', params));
        }
        case 'route': case 'cancel':
          await request('jobs/' + input.jobId + '/' + input.action, input.action === 'route' ? { nodeId: input.nodeId } : {});
          return { id: input.jobId };
        case 'pause':
          return parse(z.object({ paused: z.boolean() }), await request('nodes/' + input.nodeId + '/pause', {}));
        case 'artifact':
          return { content: await request('jobs/' + input.jobId + '/' + input.kind) };
      }
    },
  };
}

const labels = {
  unassigned: 'Ждёт назначения', queued: 'В очереди', running: 'В работе', verified: 'Проверено',
  failed: 'Ошибка', blocked: 'Заблокировано', needs_clarification: 'Нужно уточнение', cancelled: 'Отменено',
};

async function importJob(graph: Graph, ctx: Ctx, projectId: string, job: JiraJob, fetchedAt: string, aboutId?: string) {
  const mode = job.demo ? 'Тест с готовыми ответами' : job.liveSample ? 'Пример с моделью' : 'Задача Jira';
  const status = ['unassigned', 'queued'].includes(job.status) ? 'todo'
    : job.status === 'running' ? 'doing' : job.status === 'verified' ? 'done' : 'blocked';
  const lines = [
    labels[job.status],
    ...(job.result?.files ?? []).map(name => 'Файл · ' + name),
    ...(job.result?.checks ?? []).map(c => [c.phase, c.name, c.status].join(' · ')),
  ];
  // Предоставляем участникам только краткий отчёт. URL панели, логи, код,
  // черновик PR, расходы и данные учётных записей остаются у владельца.
  return graph.atomic(ctx, projectId, async (_, tx, me) => {
    requireOwner(me);
    const source = 'Jira AI Engineer';
    const [assigned] = await tx.query(`select 1 from sources s join edges e on e.from_id=s.object_id
      where s.project_id=$1 and s.source=$2 and s.external_id=$3 and e.relation='routed_to'`, [projectId, source, job.id]);
    if (assigned) throw new Fault(409, 'JIRA_ASSIGNED', 'Сначала снимите назначение ноды Замысла с этой задачи.');
    const { objectId, version } = await graph.create(tx, ctx.channel, projectId, me, {
      type: 'task', title: (job.ticket.key + ' · ' + job.ticket.title).slice(0, 300).toWellFormed(),
      fields: { status, description: [source, mode, job.sourceRepository, job.scenarioId, job.id].filter(Boolean).join(' · '),
        result: lines.join('\n').slice(0, 200_000).toWellFormed() },
      sources: [{ source, externalId: job.id, revision: job.status, fetchedAt }],
      links: aboutId ? [{ relation: 'about', toId: aboutId }] : [],
    });
    return { objectId, version };
  });
}

// Одна доверенная панель на указанный проект. Клиент не может выбрать сервер,
// передать реквизиты или обратиться к произвольному пути Fleet.
export function jiraFleet(graph: Graph, origin: string, env: NodeJS.ProcessEnv = process.env) {
  const project = env.ZAMYSEL_JAI_PROJECT_ID?.trim().toLowerCase();
  const address = env.ZAMYSEL_JAI_URL?.trim(), token = env.ZAMYSEL_JAI_ADMIN_TOKEN?.trim();
  const url = address && URL.canParse(address) ? new URL(address) : null;
  const panel = url && url.href === url.origin + '/' && token && url.origin !== origin &&
    (url.protocol === 'https:' || (url.protocol === 'http:' && local(url))) ? connect(url, token) : null;
  const panelUrl = url && (url.protocol === 'https:' || local(new URL(origin))) ? url.origin : null;
  const oneTime = !!panelUrl && url?.protocol === 'http:';
  async function owner(ctx: Ctx, projectId: string) {
    requireOwner(await requireMember(graph.db, ctx, projectId));
    if (ctx.channel !== 'web') throw notFound();
    if (!project || !isUuid(project) || projectId.toLowerCase() !== project) return false;
    if (!panel) throw disconnected();
    return true;
  }
  return {
    async dashboard(ctx: Ctx, projectId: string, job?: string) {
      if (!await owner(ctx, projectId) || !panel) return { configured: false as const };
      return { configured: true as const, panelUrl, oneTime, ...await panel.dashboard(job) };
    },
    async act(ctx: Ctx, projectId: string, input: JiraAction) {
      if (!await owner(ctx, projectId) || !panel) throw disconnected();
      if (input.action === 'open') {
        if (!panelUrl) throw disconnected();
        const job = input.jobId ? '/' + input.jobId : '';
        const hash = oneTime ? '#login/' + await panel.open() + job : job ? '#jobs' + job : '';
        return { url: panelUrl + '/' + hash };
      }
      if (input.action === 'import') {
        const fetchedAt = new Date().toISOString();
        const { jobs } = await panel.dashboard(input.jobId);
        const job = jobs.find(j => j.id === input.jobId);
        if (!job) throw notFound('Запуск не найден в Jira AI Engineer.');
        return importJob(graph, ctx, projectId, job, fetchedAt, input.aboutId);
      }
      return panel.action(input);
    },
  };
}
