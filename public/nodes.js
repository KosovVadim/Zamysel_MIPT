import { busy, copy, failure, h, icon, moment, notice, plural, skeleton, toast } from '/ui.js';
import { projectRuns } from '/runs.js';

const templates = [
  { title: 'Универсальная', purpose: 'Задачи без узкой специализации', tools: ['MCP'], agent: 'Codex' },
  { title: 'Веб-разработка', purpose: 'Интерфейсы, API и тесты в браузере', tools: ['Node.js', 'Python', 'Chromium'], agent: 'Codex',
    keywords: ['браузер', 'интерфейс', 'browser', 'frontend', 'css', 'html', 'react', 'playwright', 'ui'] },
  { title: 'Мобильная разработка', purpose: 'Приложения для iOS и Android', tools: ['Node.js', 'Java'], agent: 'Claude Code',
    keywords: ['android', 'ios', 'react native', 'expo', 'mobile', 'gradle', 'kotlin', 'swift'] },
  { title: 'Анализ материалов', purpose: 'Сверка документов и источников', tools: ['MCP', 'PDF'], agent: 'MCP',
    keywords: ['условия', 'сроки', 'документы', 'отчёт', 'программы'] },
];
const statuses = { todo: 'К работе', doing: 'В работе', blocked: 'Препятствие', done: 'Готово' };
const button = (text, onclick, style = '', glyph) => h('button', { type: 'button', class: 'btn ' + style, onclick }, glyph && icon(glyph), text);
const label = (text, tone) => h('span', { class: 'badge ' + tone }, text);
const option = (value, text, selected) => h('option', { value, selected: value === selected }, text);
const list = children => h('ul', { class: 'list' }, children.map(c => h('li', {}, c)));
const summary = (title, subtitle) => h('div', {}, h('strong', {}, title), subtitle && h('small', {}, subtitle));
const item = (glyph, title, info, click) => h('button', { type: 'button', class: 'row', onclick: click }, icon(glyph), summary(title, info));
const header = (title, ...actions) => h('header', { class: 'panel-head' }, h('h2', {}, title), ...actions);
const panel = (...kids) => h('section', { class: 'panel' }, kids);
const toolTags = tools => h('span', { class: 'tool-tags' }, tools?.length ? tools.map(t => h('span', {}, t)) : '—');
const pick = (name, value, entries, change) => h('select', { class: 'input', 'aria-label': name, onchange: e => change(e.target.value) },
  Object.entries(entries).map(([v, text]) => option(v, text, value)));

// Активность профиля определяет маршрутизацию. Связь с процессом проверяется отдельно.
function signalLabel(c) {
  if (!c) return ['Нет сигнала', 'unknown'];
  if (c.state === 'stopped') return ['Остановлен', 'unknown'];
  if (!c.online) return ['Нет связи', 'paused'];
  if (c.state === 'error') return ['Ошибка', 'blocked'];
  return c.state === 'busy' ? ['В работе', 'doing'] : ['На связи', 'active'];
}
const loopback = url => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
const modelName = /^[a-zA-Z0-9._:/+-]+$/;
function workerWizard(p, n, close) {
  const field = (name, input, hint) => h('label', {}, name, input, hint && h('small', {}, hint));
  const info = text => h('p', { class: 'meta' }, text);
  const model = h('input', { class: 'input', placeholder: 'Например, qwen2.5:3b', autocomplete: 'off', spellcheck: 'false',
    value: modelName.test(n.fields.model || '') ? n.fields.model : '' });
  const url = h('input', { class: 'input', type: 'url', spellcheck: 'false', autocomplete: 'off',
    value: 'http://127.0.0.1:11434/v1/chat/completions' });
  const format = pick('Формат ответа', 'text', { text:'Текст', brief:'Кратко для малой модели', plan:'План в JSON' }, () => {});
  const limit = h('input', { class: 'input', type: 'number', min:8000, max:64000, value:64000, inputmode:'numeric' });
  const error = h('p', { role:'alert', class:'error' });
  const settings = h('textarea', { class:'input worker-file', rows:9, readonly:true, spellcheck:'false', 'aria-label':'Настройки исполнителя' });
  const copyField = (field, title) => button(title, async () => {
    if (await copy(field.value)) toast('Скопировано'); else { field.focus(); field.select(); }
  }, '', 'copy');
  const command = (name, value) => {
    const field = h('input', { class:'input', 'aria-label':name, value, readonly:true });
    const copy = copyField(field, 'Копировать');
    copy.setAttribute('aria-label', 'Скопировать ' + name.toLowerCase());
    copy.replaceChildren(icon('copy'));
    return h('div', {class:'worker-cmd'}, field, copy);
  };
  const download = () => {
    const href = URL.createObjectURL(new Blob([settings.value + '\n'], {type:'text/plain;charset=utf-8'}));
    h('a', { href, download:'.env.worker' }).click();
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
  };
  function configure() {
    const invalid = (input, message) => { error.textContent = message; input.focus(); };
    if (location.protocol !== 'https:' && !loopback(location)) {
      error.textContent = 'Для удалённого сервера нужен HTTPS. Откройте проект по защищённому адресу.';
      return;
    }
    if (!modelName.test(model.value.trim())) return invalid(model, 'Введите имя модели без пробелов. Допустимы латинские буквы, цифры и . _ : / + -');
    const endpoint = URL.canParse(url.value) && new URL(url.value);
    if (!endpoint || !['http:', 'https:'].includes(endpoint.protocol) || !loopback(endpoint) ||
        endpoint.username || endpoint.password || endpoint.hash || endpoint.search || endpoint.pathname === '/')
      return invalid(url, 'Укажите локальный адрес Chat Completions без пароля и параметров, например http://127.0.0.1:8080/v1/chat/completions.');
    if (!limit.value || !limit.checkValidity()) return invalid(limit, 'Лимит контекста должен быть целым числом от 8 000 до 64 000.');
    settings.value = ['PUBLIC_URL=' + location.origin, 'WORKER_PROJECT=' + p.id, 'WORKER_NODE=' + n.id,
      'WORKER_MODEL_URL=' + endpoint.href, 'WORKER_MODEL=' + model.value.trim(), 'WORKER_FORMAT=' + format.value,
      'WORKER_CONTEXT_CHARS=' + limit.valueAsNumber, 'WORKER_LOGIN=', 'WORKER_PASSWORD='].join('\n');
    error.textContent = '';
    step(1);
  }
  const configureStep = h('div', {class:'form'},
    field('Имя модели', model, 'Укажите точное имя из локального сервера моделей.'),
    field('Адрес модели', url, 'OpenAI Chat Completions на машине исполнителя. Для llama.cpp часто используют порт 8080.'),
    h('div', {class:'worker-options'}, field('Формат ответа', format), field('Символов контекста', limit)),
    info('Сначала попадут задача и профиль с памятью, затем прикреплённые материалы и общие записи. Лимит относится к символам JSON. В кратком режиме модель получает до 1 450 байт с заданием и первыми источниками.'),
    error, button('Подготовить настройки', configure, 'main'));
  const saveStep = h('div', {class:'form'},
    info('Сохраните файл .env.worker в корне копии «Замысла» на машине с моделью. Впишите логин и пароль отдельного участника только в этот файл.'),
    settings, h('div', {class:'worker-options'}, button('Скачать .env.worker', download, '', 'download'), copyField(settings, 'Скопировать настройки')),
    info('Ограничьте доступ к файлу своей учётной записью. В Linux и macOS выполните chmod 600 .env.worker.'),
    button('К проверке', () => step(2), 'main'));
  const runStep = h('div', {class:'form'},
    info('В терминале машины с моделью откройте папку проекта. Нужен Node.js 24 или новее. Для первой установки выполните npm ci.'),
    h('strong', {}, 'Проверить без получения задачи'), command('Команду проверки', 'npm run worker -- --check'),
    info('Проверит вход, права на ноду, чтение очереди и ответ локальной модели на тестовый вопрос.'),
    h('strong', {}, 'Запустить обработку очереди'), command('Команду запуска', 'npm run worker -- --watch'),
    info('Оставьте процесс запущенным. Индикатор связи сверху обновляется автоматически. Для одной задачи выполните npm run worker.'),
    button('Закрыть мастер', close, 'main'));
  const title = h('h3', {tabindex:'-1'}), content = h('div', {});
  const box = h('div', {class:'worker-wizard'}, title, content);
  function step(index) {
    title.textContent = (index + 1) + ' из 3 · ' + ['Локальная модель', 'Файл настроек', 'Проверка и запуск'][index];
    content.replaceChildren([configureStep,saveStep,runStep][index]);
    if (index) content.append(button('Назад', () => step(index-1), 'quiet', 'back'));
    if (title.isConnected) { title.focus({preventScroll:true}); title.closest('.body').scrollTop = 0; }
  }
  step(0);
  return box;
}

export function fleet(p, { call, mutate, sheet, back, edit, openObject, pull, keyer }) {
  const owner = p.manifest.role === 'owner', path = '/projects/' + p.id;
  const get = sub => call(p, 'GET', path + sub);
  const object = id => openObject(p, id);
  const objects = (type, cursor) => call(p, 'POST', '/query', { mode: 'list', projectId: p.id, filters: { types: [type] }, limit: 20, cursor });
  const create = (type, initial = {}) => edit(p, type, null, null, initial);
  const from = (o, type) => create(type, { title: o.title, ...o.fields });
  const nodes = async () => {
    const rows = [];
    let cursor = '';
    do {
      const r = await get('/nodes?limit=100' + (cursor ? '&cursor=' + cursor : ''));
      rows.push(...r.items); cursor = r.nextCursor;
    } while (cursor);
    return rows.sort((a,b) => a.title.localeCompare(b.title, 'ru'));
  };
  const runs = projectRuns(p, { call, sheet, back, object, pull, keyer, nodes, signalLabel, button, panel, header });

  function newNode() {
    const box = h('div', {}, skeleton(2));
    const layer = sheet('Новая нода', [
      button('Настроить с нуля', async () => { await back(); create('node'); }, 'main', 'plus'),
      h('h3', {}, 'На основе шаблона'), box,
    ], { project: p });
    const choose = async initial => { if (!layer.el.isConnected) return; await back(); create('node', initial); };
    const choices = list(templates.map(t => item('node_template', t.title, t.purpose, () => choose(t))));
    box.replaceChildren(choices);
    moreObjects(box, 'node_template', o => item('node_template', o.title, o.fields.purpose, e => busy(e.currentTarget, async () => {
      const full = await get('/objects/' + o.id);
      await choose({ title: full.title, ...full.fields });
    })));
  }

  async function moreObjects(box, type, render, cursor) {
    const next = h('div', {});
    box.append(next);
    try {
      const page = await objects(type, cursor);
      const load = e => { e.currentTarget.remove(); moreObjects(box, type, render, page.nextCursor); };
      next.replaceWith(page.items.length ? list(page.items.map(render)) : '', page.nextCursor ? button('Показать ещё', load) : '');
    } catch (e) { next.replaceChildren(failure(e, () => { next.remove(); moreObjects(box, type, render, cursor); })); }
  }

  function dispatch(task) {
    const box = h('div', { class: 'form' }, skeleton(2)), error = h('p', { class: 'error', role: 'alert' });
    const layer = sheet('Назначить ноду', [h('strong', {}, task.title), box, error], { project: p });
    const key = keyer();
    const assign = nodeId => e => busy(e.currentTarget, async () => {
      const op = { op: 'dispatch', objectId: task.id, baseVersion: task.version, nodeId };
      await mutate(p, op, key(op));
      if (layer.el.isConnected) await back();
      await pull(p);
      toast(nodeId ? 'Нода назначена' : 'Назначение снято');
    }, e => { error.textContent = e.message; });
    const load = async () => {
      try {
        const bot = p.manifest.infobotNodeId;
        const chatJob = ['Инфобот · RAG', 'Инфобот · Индексация'].includes(task.fields.description);
        const all = await nodes(), active = all.filter(n => n.fields.state === 'active' && (!bot || (n.id === bot) === chatJob));
        const prev = task.nodeId ?? task.links?.find(l => l.relation === 'routed_to')?.toId;
        box.replaceChildren(...(active.length ? [
          button('Подобрать автоматически', assign('auto'), 'main', 'route'),
          h('p', { class: 'meta' }, 'Приоритет у исполнителей на связи. Среди подходящих нод учитываются ключевые слова и нагрузка.'),
          list(active.map(n => item('node', n.title, [n.id === prev && 'Назначена', signalLabel(n.connection)[0], n.fields.purpose, plural(n.pending+n.running,'задача','задачи','задач')].filter(Boolean).join(' · '), assign(n.id)))),
        ] : [notice('Нет активных нод', owner ? 'Создайте ноду или снимите её с паузы.' : 'Обратитесь к владельцу проекта.')]),
        prev ? button('Снять назначение', assign(null), 'quiet') : '');
      } catch (e) { box.replaceChildren(failure(e, load)); }
    };
    load();
  }

  function context(nodeId, taskId) {
    const box = h('div', { class:'form' });
    const nano = nodeId === p.manifest.infobotNodeId;
    let budget = '', generation = 0;
    const mode = nano ? h('p', {class:'meta'}, 'Здесь показаны связи профиля. Инфобот дополнительно ищет по выбранной заметке или по проекту.') :
      h('label', { class:'field' }, 'Что показать', pick('Набор материалов', budget, {
        '': 'Все связи · кратко', '8k':'Для модели · 8 000 символов', '16k':'Для модели · 16 000 символов',
        '32k':'Для модели · 32 000 символов', '64k':'Для модели · 64 000 символов',
      }, value => { budget = value ? parseInt(value,10)*1000 : ''; next(); }));
    sheet('Контекст ноды', [mode,box], {project:p, onClose:() => { ++generation; }});
    const groups = { task:'Для задачи', node:'Для этой ноды', shared:'Для всех нод' };
    const next = async cursor => {
      const turn = ++generation;
      const loading = skeleton(2);
      if (cursor) box.append(loading); else box.replaceChildren(loading);
      try {
        const query = new URLSearchParams({ ...(taskId && {taskId}), ...(cursor && {cursor}), ...(budget && {budget}) });
        const page = await get('/nodes/' + nodeId + '/context?' + query);
        if (turn !== generation) return;
        loading.remove();
        if (!cursor) {
          const command = 'Прочитай через MCP query mode=context projectId=' + p.id + ' id=' + nodeId + (taskId ? ' taskId=' + taskId : '') + '. Проверь связанные источники и версии материалов.';
          const field = h('textarea', { class:'input', rows:3, readonly:true, 'aria-label':'Запрос для ассистента', value:command });
          const memory = page.node.fields.memory?.replace(/· [a-f0-9]{64}$/, '').trim();
          box.append(h('strong', {}, page.node.title), page.task ? h('p', {}, page.task.title) : '');
          if (page.coverage) {
            const c = page.coverage;
            const required = c.requiredResults ?? 0;
            const complete = page.items.slice(0,required).filter(i => i.fields.result && !c.shortened.includes(i.id)).length;
            const json = JSON.stringify(page);
            const summary = h('div', {class:'worker-status'},
              h('div', {class:'worker-info',role:'status'},
                h('strong', {}, json.length.toLocaleString('ru-RU') + ' из ' + c.budget.toLocaleString('ru-RU') + ' символов JSON'),
                h('p', {}, 'Материалов в пакете — ' + page.items.length + '. Пропущено — ' + c.omitted + '. Сокращено записей — ' + c.shortened.length + '.'),
                required > 0 && h('p', { class:complete < required ? 'error' : 'meta' }, 'Полных результатов для итога — ' + complete + ' из ' + required + '.'),
                h('p', {class:'meta'}, 'Предпросмотр для локального исполнителя. При запуске он получит актуальные версии.')));
            box.append(summary, h('details', {class:'worker-mcp'}, h('summary', {}, 'Посмотреть JSON'),
              h('textarea', {class:'input worker-file', readonly:true, rows:9, 'aria-label':'Пакет контекста', value:JSON.stringify(page,null,2)})));
          }
          if (memory) box.append(h('h3', {}, 'Память ноды'), h('p', { class:'text context-memory' }, memory));
          if (page.node.fields.instructions) box.append(h('details', {class:'worker-mcp'}, h('summary', {}, 'Инструкция ноды'),
            h('p',{class:'text context-memory'}, page.node.fields.instructions)));
          if (!page.coverage) box.append(h('details', {class:'worker-mcp'}, h('summary', {}, 'Запрос для ассистента'), field,
            button('Скопировать запрос для MCP', async () => {
              if (await copy(command)) toast('Запрос скопирован'); else { field.focus(); field.select(); }
            }, '', 'copy')));
        }
        for (const [scope, title] of Object.entries(groups)) {
          const items = page.items.filter(i => i.scope === scope);
          if (items.length) box.append(h('h3', {}, title), list(items.map(o => item(o.type, o.title,
            ['Версия ' + o.version, page.coverage?.shortened.includes(o.id) && 'Сокращено',
              o.fields.result || o.excerpt || o.fields.body || o.fields.description || o.fields.summary].filter(Boolean).join(' · '), () => object(o.id)))));
        }
        if (!cursor && !page.items.length) box.append(h('p', { class:'meta' },
          page.coverage?.omitted ? 'Материалы не поместились. Попробуйте увеличить лимит.' : 'Связанных материалов пока нет.'));
        if (page.nextCursor) box.append(button('Показать ещё', e => { e.currentTarget.remove(); next(page.nextCursor); }));
      } catch (e) {
        if (turn === generation && e.code !== 'GONE') {
          const retry = failure(e, () => { retry.remove(); next(cursor); });
          loading.replaceWith(retry);
        }
      }
    };
    next();
  }

  function connect(n) {
    const status = h('div', {class:'worker-info', role:'status'}, 'Проверяем связь…');
    let timer, closed = false, previous = '', loading = false;
    const refresh = async () => {
      if (closed || loading) return;
      clearTimeout(timer);
      loading = true;
      try {
        const { active, connection: c } = await get('/nodes/' + n.id + '/status');
        const value = JSON.stringify([active,c]);
        if (closed || previous === value) return;
        previous = value;
        const member = p.members.find(m => m.memberId === c?.memberId);
        const hint = !c ? 'Сигналов пока нет. После запуска исполнитель отметится здесь.' :
          c.state === 'stopped' ? 'Исполнитель завершил работу. Для постоянной обработки оставьте процесс запущенным.' :
          !c.online ? 'За последние 90 секунд сигналов не было. Проверьте сеть и процесс на машине исполнителя.' :
          c.state === 'error' ? 'Исполнитель сообщил об ошибке. Проверьте журнал и задачи с препятствиями.' :
          c.state === 'busy' ? 'Исполнитель обрабатывает задачу.' : 'Исполнитель подключён и ожидает задачи.';
        status.replaceChildren(h('div', {class:'worker-title'}, label(...signalLabel(c)), h('strong', {}, n.title)),
          h('p', {}, hint), ...(c ? [h('p', {class:'meta'}, [c.kind === 'nano' ? 'Nano' : 'Worker', member?.displayName,
            'Последний сигнал ' + moment(c.seenAt)].filter(Boolean).join(' · '))] : []),
          active ? '' : h('strong', {}, 'Профиль на паузе. Владелец может возобновить приём задач.'));
        updateSignal(n.id, c, active);
      } catch (e) {
        previous = '';
        if (!closed && e.code !== 'GONE') status.replaceChildren(h('p', {class:'error'}, e.message));
      } finally {
        loading = false;
        if (!closed) timer = setTimeout(() => { if (!document.hidden) refresh(); }, 10_000);
      }
    };
    const visible = () => { if (!document.hidden) refresh(); };
    const nano = n.id === p.manifest.infobotNodeId;
    const check = button('', e => busy(e.currentTarget, refresh), 'quiet', 'history');
    check.setAttribute('aria-label', 'Обновить статус');
    check.title = 'Обновить статус';
    sheet('Подключить исполнителя', [
      h('div', {class:'worker-status'}, status, check),
      nano ? h('div', {class:'form'}, h('h3', {}, 'Инфобот на Nano'),
        h('p', {}, 'Эта нода обрабатывает вопросы чата и индексирует материалы. Её очередь обслуживает агент Nano.'),
        h('details', {class:'worker-mcp'}, h('summary', {}, 'Диагностика по SSH'),
          h('p', {class:'meta'}, 'На машине с tools/nano/agent.mjs проверьте ответы модели и сервера векторов.'),
          h('code', {}, 'curl -fsS http://127.0.0.1:18311/health && curl -fsS http://127.0.0.1:18312/health')),
        h('a', {class:'btn main',href:'/infobot.html'}, 'Открыть чат с Инфоботом')) : workerWizard(p, n, () => back()),
      h('details', {class:'worker-mcp'}, h('summary', {}, 'Использовать личного ассистента через MCP'),
        h('p', {class:'meta'}, 'Подключите MCP в настройках «Замысла» и передайте ассистенту запрос из контекста ноды. Ассистенты MCP не отправляют сигналы исполнителя.'),
        button('Контекст ноды', () => context(n.id), '', 'shared_context')),
    ], { project:p, onClose: () => { closed = true; clearTimeout(timer); document.removeEventListener('visibilitychange', visible); } });
    document.addEventListener('visibilitychange', visible);
    refresh();
  }

  function controls(o) {
    const route = o.links.find(l => l.relation === 'routed_to');
    if (o.type === 'note' || o.type === 'startup')
      return [button('Совместная работа', () => runs.compose(o), '', 'graph')];
    if (o.type === 'task') return [
      o.fields.status !== 'done' && button(route ? 'Сменить ноду' : 'Назначить ноду', () => dispatch(o), '', 'node'),
      route && button('Контекст ноды', () => context(route.toId, o.id), '', 'shared_context'),
    ];
    if (o.type === 'node') return [button('Контекст ноды', () => context(o.id), 'main', 'shared_context'),
      button('Подключить исполнителя', () => connect(o), '', 'route'),
      owner && button('Сохранить как шаблон', () => from(o, 'node_template'), '', 'node_template'),
      owner && pause(o)];
    if (o.type === 'node_template' && owner) return [button('Создать ноду', () => from(o, 'node'), 'main', 'plus')];
    return [];
  }
  function pause(n) {
    const active = n.fields.state === 'active';
    return button(active ? 'На паузу' : 'Возобновить', e => busy(e.currentTarget, async () => {
      await mutate(p, { op: 'patch', objectId: n.id, baseVersion: n.version, patch: { fields: { state: active ? 'paused' : 'active' } } });
      await pull(p);
    }), 'compact');
  }

  let search = '', state = '', selected = '', status = 'open', seq = 0, poll;
  const signals = new Map();
  function updateSignal(id, connection, active) {
    const row = signals.get(id);
    if (!row) return;
    row.node.connection = connection;
    const [text,tone] = signalLabel(connection);
    row.btn.replaceChildren(label(text,tone), h('span', {class:active ? '' : 'paused'}, active ? 'Активна' : 'Пауза'));
    row.btn.setAttribute('aria-label', [row.node.title, text, active ? 'Активна' : 'Пауза', 'Подключить исполнителя'].join(' · '));
  }
  function statusButton(node) {
    const btn = h('button', { type:'button', class:'worker-link', title:'Подключение и диагностика', onclick:() => connect(node) });
    signals.set(node.id, { node, btn });
    updateSignal(node.id, node.connection, node.fields.state === 'active');
    return btn;
  }
  function machines(all) {
    const content = h('div', {}), draw = () => {
      signals.clear();
      const filtered = all.filter(n => (!state || n.fields.state === state) &&
        [n.title,n.fields.agent,n.fields.model,n.fields.purpose,...(n.fields.tools ?? []),...(n.fields.keywords ?? [])].join(' ').toLowerCase().includes(search.toLowerCase().trim()));
      const head = h('div', { class: 'node-line titles' }, ['Нода','Статус','Агент и модель','Инструменты','Контекст','Задачи',owner ? 'Управление' : ''].map(t => h('span', {}, t)));
      const rows = filtered.map(n => h('div', { class: 'node-line' },
        h('button', { type: 'button', class: 'machine', onclick: () => object(n.id) }, h('span', {class:'machine-icon'}, icon('node')), summary(n.title, n.fields.purpose)),
        statusButton(n),
        summary(n.fields.agent || 'MCP', n.fields.model), toolTags(n.fields.tools),
        button(plural(n.materials, 'связь', 'связи', 'связей'), () => context(n.id), 'inline'),
        button(plural(n.running + n.pending, 'задача', 'задачи', 'задач'), () => { selected = n.id; status = 'open'; refreshQueue(); queueBox.scrollIntoView({block:'nearest'}); }, 'inline'),
        owner && pause(n)));
      content.replaceChildren(...(rows.length ? [head, ...rows] : [notice(all.length ? 'Ноды не найдены' : 'Пока нет нод',
        all.length ? 'Измените запрос или фильтр.' : owner ? 'Выберите готовый профиль или настройте свой.' : 'Ноды создаёт владелец проекта.')]));
    };
    draw();
    return panel(header('Исполнители', h('div', { class: 'node-filters' },
      h('label', {}, icon('search'), h('input', { class: 'input', type: 'search', placeholder: 'Поиск нод', 'aria-label': 'Поиск нод', value: search, oninput: e => {search = e.target.value; draw();} })),
      pick('Статус ноды', state, { '': 'Все статусы', active: 'Активные', paused: 'На паузе' }, v => {state = v; draw();}))), content);
  }

  let queueBox, refreshQueue;
  function tasks(all) {
    if (selected && selected !== 'none' && !all.some(n => n.id === selected)) selected = '';
    const data = h('div', {}), filters = h('div', { class: 'node-filters' });
    let generation = 0;
    const load = async (cursor, mine) => {
      const query = new URLSearchParams({limit: '8', ...(selected && {nodeId:selected}), ...(status && {status}), ...(cursor && {cursor})});
      try {
        const r = await get('/queue?' + query);
        if (mine !== generation) return;
        if (!cursor) data.replaceChildren();
        const lines = r.items.map(t => h('div', { class: 'job-line' },
          h('button', { type: 'button', class: 'job-name', onclick: () => object(t.id) }, summary(t.title, t.nodeTitle || 'Без ноды')),
          label(statuses[t.fields.status] ?? t.fields.status, t.fields.status),
          t.fields.status !== 'done' && button(t.nodeId ? 'Сменить' : 'Назначить', () => dispatch(t), 'compact')));
        data.append(lines.length ? list(lines) : notice('Таких задач нет', 'Выберите другой фильтр или добавьте задачу.'));
        if (r.nextCursor) data.append(button('Показать ещё', e => { e.currentTarget.remove(); load(r.nextCursor,mine); }, 'quiet'));
      } catch (e) { if (mine === generation) data.replaceChildren(failure(e, refreshQueue)); }
    };
    refreshQueue = () => {
      filters.replaceChildren(
        pick('Нода в очереди', selected, { '':'Все ноды', none:'Без ноды', ...Object.fromEntries(all.map(n => [n.id,n.title])) }, v => { selected = v; refreshQueue(); }),
        pick('Статус задачи', status, { open:'Открытые', '':'Все задачи', ...statuses }, v => { status = v; refreshQueue(); }));
      data.replaceChildren(skeleton(2)); load(null, ++generation);
    };
    refreshQueue();
    queueBox = panel(header('Очередь задач', button('Задача', () => create('task'), 'inline', 'plus')), filters, data);
    return queueBox;
  }

  function cancel() {
    ++seq;
    clearTimeout(poll);
    signals.clear();
  }
  async function render(body) {
    cancel();
    const turn = seq;
    try {
      const [all, shared, own] = await Promise.all([nodes(), objects('shared_context'), objects('node_template')]);
      if (turn !== seq || !body.isConnected) return;
      const stats = (glyph,count,text) => h('span', {}, icon(glyph), h('b', {}, count), text);
      const entry = o => item(o.type, o.title, o.fields.purpose || o.fields.body || moment(o.updatedAt), () => object(o.id));
      const collection = (type, title, data, empty, allow) => {
        const box = h('div', {}, data.items.length ? list(data.items.map(entry)) : h('p', {class:'panel-info'}, empty));
        if (data.nextCursor) box.append(button('Показать ещё', e => { e.currentTarget.remove(); moreObjects(box, type, entry, data.nextCursor); }, 'quiet'));
        return panel(header(title, allow && button('Добавить', () => create(type), 'inline', 'plus')), box);
      };
      const focus = body.contains(document.activeElement) && document.activeElement.getAttribute('aria-label');
      const online = stats('node',all.filter(n => n.connection?.online).length,'на связи');
      body.replaceChildren(h('div', { class: 'fleet' },
        h('div', {class:'fleet-top'}, h('h1', {}, 'Ноды проекта'), owner && h('div', {class:'fleet-actions'},
          button('Jira AI Engineer', e => busy(e.currentTarget, async () => {
            const { openJira } = await import('/jira.js');
            openJira(p, { call, sheet, back, openObject, pull });
          }), 'quiet'),
          button('Новый шаблон', () => create('node_template'), '', 'node_template'), button('Новая нода', newNode, 'main', 'plus'))),
        h('div', {class:'fleet-stats'}, stats('node',all.length,'всего'),online,
          stats('doing',all.reduce((a,n)=>a+n.running,0),'в работе'),stats('todo',all.reduce((a,n)=>a+n.pending,0),'в ожидании')),
        runs.panel(), machines(all), h('div', { class: 'fleet-bottom' }, tasks(all), h('div', {class:'fleet-side'},
          collection('shared_context','Общий контекст',shared,'Добавьте запись или прикрепите материалы для всех нод проекта.',true),
          collection('node_template','Шаблоны проекта',own,'Сохраните настройки ноды как шаблон, чтобы применять их повторно.',owner))),
      ));
      if (focus) body.querySelector('[aria-label="' + CSS.escape(focus) + '"]')?.focus({preventScroll:true});
      // Сигнал не создаёт событий проекта. Обновляем только индикаторы, сохраняя фокус и фильтры.
      const current = () => turn === seq && online.isConnected;
      const refresh = async () => {
        if (!current()) return;
        try {
          if (document.hidden || online.closest('[inert]')) return;
          const fresh = await nodes();
          if (!current()) return;
          online.querySelector('b').textContent = fresh.filter(n => n.connection?.online).length;
          const latest = new Map(fresh.map(n => [n.id,n]));
          for (const n of all) {
            n.connection = latest.get(n.id)?.connection;
            updateSignal(n.id, n.connection, latest.get(n.id)?.fields.state === 'active');
          }
        } catch {
          if (!current()) return;
          online.querySelector('b').textContent = '—';
          for (const {btn} of signals.values()) {
            btn.replaceChildren(label('Нет данных','unknown'));
            btn.setAttribute('aria-label', 'Не удалось получить статус. Подключить исполнителя');
          }
        } finally { if (current()) poll = setTimeout(refresh, 20_000); }
      };
      if (all.length) poll = setTimeout(refresh, 20_000);
    } catch (e) { if (turn === seq && e.code !== 'GONE') body.replaceChildren(failure(e, () => render(body))); }
  }
  return { render, controls, cancel };
}
