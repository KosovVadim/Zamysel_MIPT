import { busy, copy, failure, h, icon, moment, notice, plural, skeleton, toast } from '/ui.js';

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
        const all = await nodes(), active = all.filter(n => n.fields.state === 'active');
        const prev = task.nodeId ?? task.links?.find(l => l.relation === 'routed_to')?.toId;
        box.replaceChildren(...(active.length ? [
          button('Подобрать автоматически', assign('auto'), 'main', 'route'),
          h('p', { class: 'meta' }, 'Сначала по ключевым словам в названии и описании, затем по числу открытых задач.'),
          list(active.map(n => item('node', n.title, [n.id === prev && 'Назначена', n.fields.purpose, plural(n.pending+n.running,'задача','задачи','задач')].filter(Boolean).join(' · '), assign(n.id)))),
        ] : [notice('Нет активных нод', owner ? 'Создайте ноду или снимите её с паузы.' : 'Обратитесь к владельцу проекта.')]),
        prev ? button('Снять назначение', assign(null), 'quiet') : '');
      } catch (e) { box.replaceChildren(failure(e, load)); }
    };
    load();
  }

  function context(nodeId, taskId) {
    const box = h('div', { class: 'form' }, skeleton(2));
    sheet('Контекст ноды', box, { project: p });
    const next = async cursor => {
      try {
        const page = await get('/nodes/' + nodeId + '/context?' + new URLSearchParams({ ...(taskId && {taskId}), ...(cursor && {cursor}) }));
        if (!cursor) {
          const command = 'Прочитай через MCP query mode=context projectId=' + p.id + ' id=' + nodeId + (taskId ? ' taskId=' + taskId : '') + '. Проверь связанные источники и версии материалов.';
          const field = h('textarea', { class: 'input', rows: 3, readonly: true, 'aria-label': 'Запрос для ассистента', value: command });
          box.replaceChildren(h('strong', {}, page.node.title), page.task ? h('p', {}, page.task.title) : '',
            ...(page.node.fields.memory ? [h('p', { class: 'text' }, page.node.fields.memory)] : []),
            field, button('Скопировать запрос для MCP', async () => {
              if (await copy(command)) toast('Запрос скопирован'); else { field.focus(); field.select(); }
            }, '', 'copy'));
        }
        const groups = { shared: 'Для всех нод', node: 'Для этой ноды', task: 'Для задачи' };
        for (const [scope, title] of Object.entries(groups)) {
          const items = page.items.filter(i => i.scope === scope);
          if (items.length) box.append(h('h3', {}, title), list(items.map(o => item(o.type, o.title,
            o.excerpt || o.fields.body || o.fields.description || o.fields.summary || 'Версия ' + o.version, () => object(o.id)))));
        }
        if (!cursor && !page.items.length) box.append(h('p', { class: 'meta' }, 'Связанных материалов пока нет.'));
        if (page.nextCursor) box.append(button('Показать ещё', e => { e.currentTarget.remove(); next(page.nextCursor); }));
      } catch (e) { box.append(failure(e, () => next(cursor))); }
    };
    next();
  }

  function connect(n) {
    const config = ['PUBLIC_URL=' + location.origin, 'WORKER_PROJECT=' + p.id, 'WORKER_NODE=' + n.id,
      'WORKER_MODEL_URL=http://127.0.0.1:11434/v1/chat/completions', 'WORKER_MODEL=' + (n.fields.model?.match(/^[a-zA-Z0-9._:/-]+$/)?.[0] || ''),
      'WORKER_FORMAT=text', 'WORKER_LOGIN=', 'WORKER_PASSWORD='].join('\n');
    const field = h('textarea', { class:'input', rows:8, readonly:true, value:config, 'aria-label':'Настройки исполнителя' });
    sheet('Подключить исполнителя', [
      h('p', {}, 'Для личного ассистента подключите MCP в настройках «Замысла» и передайте ему запрос из раздела «Контекст ноды».'),
      h('h3', {}, 'Локальная модель'),
      h('p', {}, 'Сохраните настройки в .env.worker на компьютере с моделью. Укажите модель, адрес и данные участника только в этом файле.'),
      field, button('Скопировать настройки', async () => {
        if (await copy(config)) toast('Настройки скопированы'); else { field.focus(); field.select(); }
      }, '', 'copy'),
      h('p', {}, 'Команда npm run worker берёт одну текстовую задачу со статусом «К работе» и сохраняет ответ модели. Для постоянного опроса очереди используйте npm run worker -- --watch. Для плана с шагами и проверками задайте WORKER_FORMAT=plan.'),
    ], { project:p });
  }

  function controls(o) {
    const route = o.links.find(l => l.relation === 'routed_to');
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

  let search = '', state = '', selected = '', status = 'open', seq = 0;
  function machines(all) {
    const content = h('div', {}), draw = () => {
      const filtered = all.filter(n => (!state || n.fields.state === state) &&
        [n.title,n.fields.agent,n.fields.model,n.fields.purpose,...(n.fields.tools ?? []),...(n.fields.keywords ?? [])].join(' ').toLowerCase().includes(search.toLowerCase().trim()));
      const head = h('div', { class: 'node-line titles' }, ['Нода','Статус','Агент и модель','Инструменты','Контекст','Задачи',owner ? 'Управление' : ''].map(t => h('span', {}, t)));
      const rows = filtered.map(n => h('div', { class: 'node-line' },
        h('button', { type: 'button', class: 'machine', onclick: () => object(n.id) }, h('span', {class:'machine-icon'}, icon('node')), summary(n.title, n.fields.purpose)),
        n.fields.state === 'active' ? label('Активна','active') : label('Пауза','paused'),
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

  async function render(body) {
    const turn = ++seq;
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
      body.replaceChildren(h('div', { class: 'fleet' },
        h('div', {class:'fleet-top'}, h('h1', {}, 'Ноды проекта'), owner && h('div', {class:'fleet-actions'},
          button('Новый шаблон', () => create('node_template'), '', 'node_template'), button('Новая нода', newNode, 'main', 'plus'))),
        h('div', {class:'fleet-stats'}, stats('node',all.length,'всего'),stats('done',all.filter(n=>n.fields.state==='active').length,'доступно'),
          stats('doing',all.reduce((a,n)=>a+n.running,0),'в работе'),stats('todo',all.reduce((a,n)=>a+n.pending,0),'в ожидании')),
        machines(all), h('div', { class: 'fleet-bottom' }, tasks(all), h('div', {class:'fleet-side'},
          collection('shared_context','Общий контекст',shared,'Добавьте запись или прикрепите материалы для всех нод проекта.',true),
          collection('node_template','Шаблоны проекта',own,'Сохраните настройки ноды как шаблон, чтобы применять их повторно.',owner))),
      ));
      if (focus) body.querySelector('[aria-label="' + CSS.escape(focus) + '"]')?.focus({preventScroll:true});
    } catch (e) { if (turn === seq && e.code !== 'GONE') body.replaceChildren(failure(e, () => render(body))); }
  }
  return { render, controls, cancel: () => { ++seq; } };
}
