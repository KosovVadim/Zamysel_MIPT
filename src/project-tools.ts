import { z } from 'zod';
import type { Ctx } from './access.ts';
import { contextBudget, heartbeatInput, appearance, Fault, filters, LIMITS, operations, queryRequest, queueParams, runControl, runInput, runParams, typeDef } from './contract.ts';
import { nodeStatus, nodeList, queue, nodeContext } from './nodes.ts';
import type { App } from './app.ts';

const projectId = z.string().max(64).describe('ID проекта из projects op=list');
const need = <T>(v: T | undefined, name: string, op: string): T => { if (v === undefined) throw new Fault(422, 'VALIDATION', `Для op=${op} нужен параметр ${name}.`, { path: name }); return v; };

type Audience = {channel:'mcp'; scope?:string} |
  {channel:'most'; scope:string; owner:boolean; expanded:boolean; method:'GET'|'POST'};
type Permission = 'read'|'extendedRead'|'write'|'owner'|'account';
type Metadata = {
  name:string; title:string; description:string;
  annotations:{readOnlyHint:boolean; openWorldHint:boolean; destructiveHint?:boolean};
};
type Result = {data:object; text:string};
type Tool = Metadata & {
  inputSchema:z.ZodObject;
  execute:(args:unknown,trace:string)=>Promise<Result>;
};

// Each adapter receives only the variants it can invoke. Service methods still check live rights.
export function projectTools(app:App, ctx:Ctx, audience:Audience) {
  const {access,graph,search,files}=app;
  const {scope}=audience;
  const tools=new Map<string,Tool>();
  const extended=audience.channel==='mcp'||audience.expanded;
  const canWrite=audience.channel==='mcp'||(extended && audience.method==='POST');
  const allowed:Record<Permission,boolean>={
    read:true, extendedRead:extended, write:canWrite,
    owner:canWrite && (audience.channel==='mcp'||audience.owner),
    account:audience.channel==='mcp' && !scope
  };
  function choices<K extends string>(policy:Record<K,[Permission,string]>) {
    const keys=(Object.keys(policy) as K[]).filter(key=>allowed[policy[key][0]]);
    return z.enum(keys).describe(keys.map(key=>key+' — '+policy[key][1]).join('; '));

  }
  function define<S extends z.ZodObject>(spec:Metadata & {permission:Permission; inputSchema:S},
    handle:(args:z.output<S>,trace:string)=>Promise<Result>) {
    if(!allowed[spec.permission]) return;
    if(tools.has(spec.name)) throw new Error('Duplicate tool '+spec.name);
    tools.set(spec.name,{...spec,execute:async(raw,trace)=>{
      const parsed=spec.inputSchema.safeParse(raw);
      if(!parsed.success) throw new Fault(422,'VALIDATION',parsed.error.issues[0].message);
      if(scope && parsed.data.projectId!==scope) throw new Fault(403,'PROJECT_SCOPE','Запросите этот проект.');
      return handle(parsed.data,trace);
    }});
  }
  const read = { readOnlyHint: true, openWorldHint: false }, edit = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

  define({ name:'projects', permission:'read',
    title: 'Проекты', annotations: edit,
    description: 'Проекты пользователя. op=heartbeat — сообщить состояние своего исполнителя (projectId, nodeId, signal). op=list — доступные проекты; op=manifest — краткая карта выбранного: типы, представления, навыки, твой memberId, права, курсор; op=create — новый проект (name, requestId, description, icon, preset="osp" для предметного набора ОСП); op=seen — отметить новости проекта прочитанными до seq из op=list, если об этом попросил пользователь. Только владелец и только по прямому поручению: op=update — название, описание или значок (icon: две цифры, рисунок 0–9 и цвет 0–4); op=extendSchema — новый тип или новые поля, варианты и связи существующего (type, definition целиком: возьми её из query mode=schema и дополни); op=setTrustedSources — полный список доверенных источников (sources). При ошибке NOT_FOUND повтори op=list.',
    inputSchema: z.strictObject({ op: choices({
      list:['account','проекты аккаунта'],
      manifest:['read','карта проекта, права и курсор'],
      create:['account','создать проект (name, requestId)'],
      update:['owner','изменить name, description или icon'],
      seen:['write','отметить прочитанным до seq'],
      extendSchema:['owner','расширить тип (type, definition)'],
      setTrustedSources:['owner','заменить список sources'],
      startRun:['write','совместная работа над идеей (run с 2–12 поручениями и необязательным итогом synthesis)'],
      controlRun:['write','остановить запуск или повторить заблокированные поручения (runId, control)'],
      heartbeat:['write','состояние исполнителя (nodeId, signal)']
    }), run:runInput.optional(), runId:z.uuid().optional(), control:runControl.optional(),
      nodeId:projectId.optional(), signal:heartbeatInput.optional(), projectId: projectId.optional(), name: appearance.name.optional(),
      description: appearance.description.optional(), icon: appearance.icon.optional(), preset: z.enum(['osp']).optional(), requestId: z.string().min(1).max(100).optional(), cursor: z.string().max(1000).optional(),
      seq: z.number().int().min(0).max(2 ** 31 - 1).optional(), type: z.string().max(60).optional(), definition: typeDef.optional(), sources: z.array(z.string().trim().min(1).max(120)).max(50).optional() }),
  }, async a => {
    if (scope && ['list','create'].includes(a.op))
      throw new Fault(403, 'PROJECT_SCOPE', 'Для этого адреса доступен только текущий проект.');
    if (a.op === 'manifest') { const data = await graph.manifest(ctx, need(a.projectId, 'projectId', a.op)); return { data, text: `Проект «${data.name}». Дальше используй query.` }; }
    if (a.op === 'create') { const data = await app.createProject(ctx, { name: need(a.name, 'name', a.op), description: a.description, icon: a.icon, preset: a.preset, requestId: need(a.requestId, 'requestId', a.op) }); return { data, text: `Проект «${data.name}» создан.` }; }
    if (a.op !== 'list') {
      const id = need(a.projectId, 'projectId', a.op);
      if (a.op === 'startRun') return {data:await app.runs.start(ctx,id,need(a.run,'run',a.op)),text:'Совместная работа запланирована.'};
      if (a.op === 'controlRun') return {data:await app.runs.control(ctx,id,need(a.runId,'runId',a.op),need(a.control,'control',a.op)),text:'Состояние запуска обновлено.'};
      if (a.op === 'heartbeat') return {data:await app.reportNode(ctx,id,need(a.nodeId,'nodeId',a.op),need(a.signal,'signal',a.op)),text:'Сигнал исполнителя записан.'};
      if (a.op === 'seen') return { data: await access.seen(ctx, id, need(a.seq, 'seq', a.op)), text: 'Новости отмечены прочитанными.' };
      if (a.op === 'setTrustedSources') return { data: await access.setTrustedSources(ctx, id, need(a.sources, 'sources', a.op)), text: 'Список доверенных источников сохранён.' };
      if (a.op === 'extendSchema') { const data = await graph.extendSchema(ctx, id, need(a.type, 'type', a.op), need(a.definition, 'definition', a.op)); return { data, text: `Тип «${data.label}», версия ${data.version}.` }; }
      if (a.name === undefined && a.description === undefined && a.icon === undefined) need(undefined, 'name, description или icon', a.op);
      return { data: await access.updateProject(ctx, id, a), text: 'Проект изменён.' };
    }
    const data = await access.listProjects(ctx.userId, a.cursor);
    return { data, text: `Проектов: ${data.items.length}.${data.items.length > 1 ? ' Если неясно, о каком речь, уточни у пользователя до записи.' : ''}` };
  });
  define({ name:'query', permission:'read',
    title: 'Найти и прочитать', annotations: read,
    description: `Чтение. mode=search — поиск по смыслу (text; без projectId ищет во всех проектах пользователя), по умолчанию ${LIMITS.search} результатов. mode=list — структурный список (projectId, view или filters, sort). mode=get — карточка целиком со связями и источниками (projectId, id). mode=graph — граф проекта. mode=nodeStatus — состояние ноды по id. mode=nodes — ноды и нагрузка. mode=queue — очередь ноды: nodeId (none — без ноды), status; задачи человека бери через mode=list, у него есть syncCursor. mode=context — профиль и материалы (id ноды, при необходимости taskId), по умолчанию поля материалов сокращены до 240 символов. Передай budget от 8000 до 64000 для одного пакета с полными полями в пределах лимита, без cursor. mode=history — кто, когда, через какой канал и что поменял, от новых к старым (projectId, при необходимости id объекта). mode=schema — поля и связи типа (projectId, type). degraded=true — поиск по смыслу недоступен, найдены только совпадения по словам. weak=true — близкого ответа, скорее всего, нет. checkedAt у источника — дата последней УСПЕШНОЙ проверки; status=unverified значит, что более поздняя проверка не удалась и показана та последняя версия.`,
    inputSchema: z.strictObject({ ...queryRequest.shape, nodeId: queueParams.shape.nodeId, status: queueParams.shape.status, taskId: projectId.optional(), budget: contextBudget.optional(), mode: choices({
      search:['read','поиск по text'],
      list:['read','список по filters или view'],
      get:['read','карточка целиком по id'],
      schema:['extendedRead','схема по type'],
      graph:['extendedRead','граф проекта'],
      nodeStatus:['extendedRead','состояние ноды по id'],
      nodes:['extendedRead','список нод'],
      queue:['extendedRead','очередь по nodeId'],
      runs:['extendedRead','совместная работа по проекту или материалу (id материала)'],
      run:['extendedRead','статус и результаты совместной работы по id запуска'],
      context:['extendedRead','материалы ноды по id'],
      history:['read','история проекта или объекта по id']
    }), projectId: projectId.optional(), via: z.array(z.uuid()).min(1).max(5).optional().describe('get: путь к объекту по связям, от общего к частному, без самого объекта.'),
      previewNotes: z.boolean().optional().describe('get: включить начало до пяти связанных заметок.'),
      id: z.string().max(64).optional(), type: z.string().max(60).optional() }),
  }, async a => {
    const { id, type, mode, via, previewNotes, ...q } = a;
    if (mode !== 'get' && (via || previewNotes !== undefined)) throw new Fault(422, 'VALIDATION', 'via и previewNotes доступны в режиме get.');
    if (q.budget !== undefined && mode !== 'context')
      throw new Fault(422, 'VALIDATION', 'Лимит символов доступен только для контекста ноды.', { path: 'budget' });
    if (mode === 'graph') return {data:await graph.map(ctx,need(a.projectId,'projectId',mode)),text:'Граф проекта.'};
    if (mode === 'run') return {data:await app.runs.get(ctx,need(a.projectId,'projectId',mode),need(id,'id',mode)),text:'Ход работы нод.'};
    if (mode === 'runs') {
      const page = runParams.safeParse({sourceId:id,cursor:q.cursor,limit:q.limit});
      if (!page.success) throw new Fault(422,'VALIDATION','Проверьте id, курсор и лимит от 1 до 50.');
      return {data:await app.runs.list(ctx,need(a.projectId,'projectId',mode),page.data),text:'Список запусков.'};
    }
    if (mode === 'nodeStatus') return {data:await nodeStatus(graph.db,ctx,need(a.projectId,'projectId',mode),need(id,'id',mode)),text:'Состояние ноды.'};
    if (mode === 'nodes' || mode === 'queue' || mode === 'context') {
      const projectId = need(a.projectId, 'projectId', mode);
      const data = mode === 'nodes' ? await nodeList(graph.db, ctx, projectId, q)
        : mode === 'queue' ? await queue(graph.db, ctx, projectId, q)
        : await nodeContext(graph.db, ctx, projectId, need(id, 'id', mode), q);
      return { data, text: `Записей: ${data.items.length}${data.nextCursor ? ', есть ещё' : ''}.` };
    }
    if (mode === 'history') { const data = await graph.activity(ctx, need(a.projectId, 'projectId', mode), a.cursor, id, a.limit); return { data, text: `Событий: ${data.items.length}${data.nextCursor ? ', есть ещё' : ''}.` }; }
    if (mode === 'get') {
      const item = await graph.get(ctx, need(a.projectId, 'projectId', mode), need(id, 'id', mode));
      const data = { ...item,
        ...(via ? { breadcrumbs: await graph.breadcrumbs(ctx, item.projectId, [...via, item.id]) } : {}),
        ...(previewNotes ? { notes: await graph.notePreviews(ctx, item.projectId, item.id) } : {}) };
      return { data, text: `«${data.title}», версия ${data.version}.${data.sources.filter(s => s.status === 'unverified').map(s => ` Источник «${s.source}» сейчас недоступен; последняя успешная проверка: ${s.checkedAt.slice(0, 10)}.`).join('')}` }; }
    if (mode === 'schema') { const data = await graph.schema(ctx, need(a.projectId, 'projectId', mode), need(type, 'type', mode)); return { data, text: `Тип «${data.label}».` }; }
    const data = mode === 'search' ? await search.search(ctx, { ...q, mode }) : await graph.list(ctx, { ...q, mode });
    return { data, text: !data.items.length ? 'Ничего не найдено.' : 'weak' in data && data.weak ? 'Есть только слабые совпадения: скорее всего, ответа в проекте нет. Не выдавай их за ответ.' : `Найдено: ${data.items.length}${data.nextCursor ? ', есть ещё' : ''}.` };
  });
  define({ name:'mutate', permission:'write',
    title: 'Изменить', annotations: { ...edit, destructiveHint: true },
    description: `Пакет из 1–${LIMITS.batch} изменений. В create.object.links[].toId и link.objectId/toId можно указать $1, $2 … (номер более ранней операции create в этом пакете, счёт с 1). С такими ссылками весь пакет атомарный, иначе операции независимы. Для новой заметки и задачи создай note первой, затем task со всеми известными полями и links:[{relation:"about",toId:"$1"}]. create — новый объект со связями (внешняя запись — с sources[].externalId, повтор её обновит); patch — только изменённые поля, null очищает; поле типа member принимает memberId из members list, поле типа date — ГГГГ-ММ-ДД; link/unlink — связь (context для материалов ноды); dispatch — назначить задачу ноде (nodeId, auto или null); work — взять или завершить назначенную задачу (nodeId, status, result); delete — только по прямому поручению; source_check — итог проверки источника. baseVersion — версия, которую последней видел пользователь: по ней сервер находит чужие правки. Результат есть по каждой операции. VERSION_CONFLICT: реши спор и повтори с новой baseVersion и новым requestId. Если ответ потерялся, повтори с тем же requestId.`,
    inputSchema: z.strictObject({ projectId, operations }),
  }, async (a,traceId) => {
    const data = await graph.mutate(ctx, a.projectId, a.operations, traceId), failed = data.results.filter(r => !r.ok);
    return { data, text: `Сохранено: ${data.results.length - failed.length} из ${data.results.length}.${failed.map(f => ` ${f.requestId}: ${f.ok ? '' : `${f.error.code} — ${f.error.message}`}`).join('')}` };
  });
  define({ name:'sync', permission:'read',
    title: 'Что изменилось', annotations: read,
    description: 'Изменения с последнего курсора (из manifest, query mode=list → syncCursor или прошлого sync). Фильтр должен совпадать с тем, для которого получен курсор; курсор manifest — без фильтра. Повторяй с nextCursor, пока hasMore=true. kind: created, updated, added (вошёл в выборку), removed (вышел), deleted. Пришёл patch для объекта, которого у тебя нет, — открой его через query mode=get. CURSOR_EXPIRED: повтори manifest.',
    inputSchema: z.strictObject({ projectId, cursor: z.string().max(1000), filters: filters.optional(), limit: z.number().int().min(1).max(LIMITS.maxPage).optional() }),
  }, async a => {
    const data = await graph.sync(ctx, a.projectId, a.cursor, a.filters, a.limit);
    return { data, text: data.changes.length ? `Изменений: ${data.changes.length}${data.hasMore ? ', есть ещё' : ''}.` : 'Новых изменений нет.' };
  });
  define({ name:'members', permission:'read',
    title: 'Команда', annotations: { ...edit, destructiveHint: true },
    description: 'op=list — участники и их memberId для назначения задач. Чужое приглашение (link — ссылка целиком, projectId не нужен): op=preview — какой проект и кто зовёт, ссылка не расходуется; op=join — вступить от имени пользователя, только после его явного согласия. Только владелец и только по прямому поручению: op=invite (requestId) — ссылка на 48 часов, одноразовая, а с shared=true для нескольких человек; op=revokeInvite (inviteId); op=revokeShared — отозвать все общие ссылки; op=remove (memberId) — отозвать доступ.',
    inputSchema: z.strictObject({ op: choices({
      list:['read','участники и их memberId'],
      preview:['account','проверить link'],
      join:['account','вступить по link'],
      invite:['owner','создать приглашение (requestId)'],
      revokeInvite:['owner','отозвать по inviteId'],
      revokeShared:['owner','отозвать общие ссылки'],
      remove:['owner','исключить по memberId']
    }), projectId: projectId.optional(), link: z.string().trim().min(1).max(500).optional(), shared: z.boolean().optional(), requestId: z.string().min(1).max(100).optional(), inviteId: z.string().max(64).optional(), memberId: z.string().max(64).optional() }),
  }, async a => {
    if (a.op === 'preview' || a.op === 'join') {
      if (scope) throw new Fault(403, 'PROJECT_SCOPE', 'Приглашения открываются вне проекта.');
      const link = need(a.link, 'link', a.op), token = /[#&?]invite=([\w-]+)/.exec(link)?.[1] ?? link;
      if (a.op === 'preview') { const data = await access.previewInvite(token); return { data, text: `${data.invitedBy} приглашает в проект «${data.projectName}». Спроси пользователя, вступать ли.` }; }
      return { data: await access.acceptInvite(ctx, token), text: 'Пользователь вступил в проект. Дальше projects op=manifest.' };
    }
    const id = need(a.projectId, 'projectId', a.op);
    if (a.op === 'invite') return { data: await access.invite(ctx, id, need(a.requestId, 'requestId', a.op), a.shared), text: a.shared ? 'Общая ссылка создана: по ней вступит каждый, кто её получит.' : 'Ссылка создана. Передай её только тому, кого приглашает пользователь.' };
    if (a.op === 'revokeInvite') return { data: await access.revokeInvite(ctx, id, need(a.inviteId, 'inviteId', a.op)), text: 'Ссылка отозвана.' };
    if (a.op === 'revokeShared') return { data: await access.revokeShared(ctx, id), text: 'Общие ссылки отозваны.' };
    if (a.op === 'remove') return { data: await access.removeMember(ctx, id, need(a.memberId, 'memberId', a.op)), text: 'Доступ отозван.' };
    const data = await access.members(ctx, id);
    return { data, text: `Участников: ${data.items.length}.` };
  });
  define({ name:'files', permission:'extendedRead',
    title: 'Файлы', annotations: edit,
    description: 'op=read — текст страницы файла (id, page), download=true добавит временную ссылку. op=upload — сохранить текст или Markdown одним вызовом (name, text, requestId; mime по умолчанию text/markdown). PDF и большие файлы: op=prepare (name, mime, size, requestId) → PUT байтов на url → op=complete (uploadId, requestId). status=failed с причиной NO_TEXT: файл сохранён, но искать по его содержимому нельзя. PROCESSING_ERROR — повтори обработку через op=retry (id).',
    inputSchema: z.strictObject({ op: choices({
      prepare:['write','подготовить загрузку (name, mime, size, requestId)'],
      complete:['write','завершить (uploadId, requestId)'],
      read:['extendedRead','текст по id и page'],
      upload:['write','загрузить (name, text, requestId)'],
      retry:['write','повторить обработку по id']
    }), text: z.string().min(1).max(200_000).optional(), projectId, id: z.string().max(64).optional(), page: z.number().int().min(1).optional(), download: z.boolean().optional(),
      name: z.string().trim().min(1).max(200).optional(), mime: z.string().max(100).optional(), size: z.number().int().min(1).max(LIMITS.fileBytes).optional(), uploadId: z.string().max(64).optional(), requestId: z.string().min(1).max(100).optional() }),
  }, async a => {
    if (a.op === 'prepare') return { data: await files.prepare(ctx, a.projectId, { name: need(a.name, 'name', a.op), mime: need(a.mime, 'mime', a.op), size: need(a.size, 'size', a.op), requestId: need(a.requestId, 'requestId', a.op) }), text: 'Передай байты методом PUT, затем вызови op=complete.' };
    if (a.op === 'complete') return { data: await files.complete(ctx, a.projectId, { uploadId: need(a.uploadId, 'uploadId', a.op), requestId: need(a.requestId, 'requestId', a.op) }), text: 'Файл сохранён, текст обрабатывается.' };
    if (a.op === 'upload') return { data: await files.upload(ctx, a.projectId, { name: need(a.name, 'name', a.op), mime: a.mime ?? 'text/markdown', text: need(a.text, 'text', a.op), requestId: need(a.requestId, 'requestId', a.op) }), text: 'Файл сохранён, текст обрабатывается.' };
    if (a.op === 'retry') return { data: await files.retry(ctx, a.projectId, need(a.id, 'id', a.op)), text: 'Обработка запущена заново.' };
    const data = await files.read(ctx, a.projectId, need(a.id, 'id', a.op), a.page, a.download);
    return { data, text: data.explanation ?? `«${data.title}»${data.page ? `, страница ${data.page} из ${data.pageCount}` : ', текст ещё обрабатывается'}.` };
  });
  return tools;
}

// MOST binds the project on the server. Neither the wire schema nor arguments select a project.
export async function mostCatalog(app:App,ctx:Ctx,audience:Extract<Audience,{channel:'most'}>,
  request:{action:'tools'|'inspect'|'invoke';tool?:string;args?:unknown},trace:string) {
  const tools=projectTools(app,ctx,audience);
  const summary=(tool:Tool)=>{
    const shape=tool.inputSchema.shape;
    const variants=shape.op ?? shape.mode;
    return {name:tool.name,title:tool.title,
      ...(variants instanceof z.ZodEnum ? {[shape.op?'op':'mode']:variants.options} : {})};
  };
  if(request.action==='tools') return {protocol:'MOST/1',method:audience.method,tools:Array.from(tools.values(),summary)};
  const tool=tools.get(request.tool??'');
  if(!tool) throw new Fault(403,'PROJECT_SCOPE','Инструмент недоступен для этого способа подключения.');
  if(request.action==='inspect') {
    const inputSchema=z.toJSONSchema(tool.inputSchema.omit({projectId:true}),{io:'input',unrepresentable:'any'});
    const selector=tool.inputSchema.shape.op ?? tool.inputSchema.shape.mode;
    const description=selector?.description ?? tool.description;
    return {...summary(tool),description,inputSchema};
  }
  let args=request.args??{};
  if(typeof args==='string' && audience.method==='GET') {
    try { args=JSON.parse(args); }
    catch { throw new Fault(422,'VALIDATION','В args нужен JSON-объект.'); }
  }
  if(!args || typeof args!=='object'||Array.isArray(args)||Object.hasOwn(args,'projectId'))
    throw new Fault(422,'VALIDATION','Передайте объект args без projectId.');
  return (await tool.execute({...args,projectId:audience.scope},trace)).data;
}
