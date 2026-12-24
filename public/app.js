import { api, ApiError, avatar, busy, copy, day, failure, h, icon, iconButton, initials, isPast, markdown, moment, newId, notice, outLink, plural, size, skeleton, toast, tone } from '/ui.js';

import { fleet } from '/nodes.js';
const nodePanel = p => p.fleet ??= fleet(p, { call, mutate, sheet, back, edit, openObject, pull, keyer });
const mark = () => h('img', { src: '/mark.svg', alt: '', width: 30, height: 30 });

const root = document.getElementById('app');
const PLURAL = { node: 'Ноды', node_template: 'Шаблоны', shared_context: 'Общий контекст', note: 'Заметки', task: 'Задачи', file: 'Файлы', startup: 'Стартапы', expert: 'Эксперты', program: 'Программы', skill: 'Навыки' };
const CHANNEL = { mcp: 'через ассистента', web: '', system: 'система' };
let me = null;

// ---------- Видимая область: на iOS клавиатура не меняет размеры страницы, поэтому следим за visualViewport ----------
const fit = () => { const v = visualViewport; document.documentElement.style.setProperty('--vh', `${v.height}px`); document.documentElement.style.setProperty('--vtop', `${v.offsetTop}px`); };
if (window.visualViewport) { fit(); visualViewport.addEventListener('resize', fit); visualViewport.addEventListener('scroll', fit); }

// ---------- Слои. Каждый слой — запись в истории браузера, поэтому «Назад» закрывает верхний, а нижние не пересоздаются ----------
const stack = []; // [{ depth, el, project?, covers?, host?, onClose?, onChanges?, onEvict?, focus }]
const top = () => stack.at(-1), here = () => history.state?.depth ?? 0;
let settled = [];
function mount(layer, depth) {
  layer.depth = depth; layer.focus = document.activeElement;
  const under = layer.covers ?? top()?.host ?? top()?.el;
  if (under) { under.inert = true; layer.under = under; }
  stack.push(layer);
  if (layer.el && !layer.el.isConnected) root.append(layer.el);
  (layer.first ?? layer.el?.querySelector('h1, h2'))?.focus({ preventScroll: true });
  return layer;
}
function open(layer, path = location.hash) { const depth = here() + 1; history.pushState({ depth }, '', path || '#/'); return mount(layer, depth); }
function drop(layer) {
  layer.onClose?.();
  if (layer.under) layer.under.inert = false;
  if (layer.el) { if (layer.sheet) { layer.el.classList.add('leaving'); setTimeout(() => layer.el.remove(), 160); } else layer.el.remove(); }
  if (layer.focus?.isConnected) layer.focus.focus({ preventScroll: true });
}
const back = (n = 1) => new Promise(done => { settled.push(done); history.go(-n); });
addEventListener('popstate', e => {
  const depth = e.state?.depth;
  if (!stack.length || location.hash.startsWith('#invite=')) { boot(); return; }
  if (depth === undefined) { const d = top().depth + 1; while (stack.length > 1) drop(stack.pop()); history.replaceState({ depth: d }, ''); route(d); return; } // адрес введён вручную
  while (stack.length > 1 && top().depth > depth) drop(stack.pop());
  // ponytail: слой, которого уже нет (после перезагрузки или «Вперёд»), не восстанавливаем, а проходим мимо.
  if (top() && top().depth !== depth) { history.back(); return; }
  settled.splice(0).forEach(f => f());
});
addEventListener('keydown', e => { if (e.key === 'Escape' && top()?.escape) { e.preventDefault(); back(); } });

const screen = (...kids) => h('div', { class: 'screen' }, kids);
const heading = (text, level = 'h1') => h(level, { tabindex: '-1' }, text);
function sheet(title, body, o = {}) {
  const box = h('div', { class: 'body' }, body);
  const el = h('div', {}, h('div', { class: 'veil', onclick: () => back() }), h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('header', {}, heading(title, 'h2'), iconButton('close', 'Закрыть', () => back())), box));
  return Object.assign(open({ el, sheet: true, escape: true, ...o }), { box });
}
const confirmSheet = (title, text, action, run) => {
  const error = h('p', { class: 'error', role: 'alert' });
  sheet(title, [h('p', {}, text), error, h('button', { type: 'button', class: 'btn danger wide', onclick: e => busy(e.currentTarget, run, x => { error.textContent = x.message; }) }, action)]);
};

// ---------- Проект: общий контекст экрана, карточек и форм ----------
const projects = new Map();
function project(id) {
  if (!projects.has(id)) projects.set(id, { id, schemas: new Map(), members: [], manifest: null, cursor: null });
  return projects.get(id);
}
/** Любой ответ 404 перепроверяется по manifest: удалён объект или закрыт весь проект. */
async function call(p, method, path, body) {
  try { return await api(method, path, body); }
  catch (e) {
    if (e.status === 401) ended();
    if (e.status === 404 && projects.get(p.id) === p) {
      try { await api('GET', `/projects/${p.id}/manifest`); } catch (x) { if (x.status === 404) { evict(p); throw Object.assign(new Error(''), { code: 'GONE' }); } }
    }
    throw e;
  }
}
const ended = () => { if (me) { me = null; location.reload(); } }; // сессия закончилась: на экране не должно остаться данных
function evict(p) {
  if (!projects.delete(p.id)) return;
  for (const k of Object.keys(sessionStorage)) if (k.startsWith(`draft:${p.id}`)) sessionStorage.removeItem(k);
  localStorage.removeItem(`view:${p.id}`);
  const first = stack.findIndex(l => l.project === p);
  for (const l of stack) l.onEvict?.();
  if (first > 0) { const n = here() - stack[first].depth + 1; for (const l of stack.slice(first)) l.el?.replaceChildren(); back(n); }
  toast('Проект больше недоступен. Его данные убраны с экрана.'); refreshHome();
}
function load(p) {
  if (p.manifest) return p;
  return p.loading ??= (async () => {
    try {
      const [manifest, members] = await Promise.all([call(p, 'GET', `/projects/${p.id}/manifest`), call(p, 'GET', `/projects/${p.id}/members`)]);
      p.manifest = manifest; p.members = members.items; p.cursor ??= manifest.cursor;
      return p;
    } finally { p.loading = null; }
  })();
}
/** Повтор после потери ответа идёт с тем же ключом и не создаёт вторую запись. Изменённое тело получает новый ключ. */
const keyer = () => { let last; return body => { const text = JSON.stringify(body); if (last?.text !== text) last = { text, id: newId() }; return last.id; }; };
async function schema(p, type) { if (!p.schemas.has(type)) p.schemas.set(type, await call(p, 'GET', `/projects/${p.id}/schema/${encodeURIComponent(type)}`)); return p.schemas.get(type); }
const person = (p, id) => p.members.find(m => m.memberId === id);
const typeLabel = (p, type) => p.manifest?.types.find(t => t.type === type)?.label ?? type;
async function mutate(p, op, requestId = newId()) {
  const { results: [r] } = await call(p, 'POST', `/projects/${p.id}/mutations`, { operations: [{ requestId, ...op }] });
  if (!r.ok) throw new ApiError(r.status, r.error);
  return r;
}
/** Дельта с последнего курсора. Полную выборку повторяем, только если изменения есть. */
async function pull(p, people = false) {
  if (!p?.cursor) return;
  if (p.pulling) return p.pulling.then(() => pull(p, people)); // своя правка могла не попасть в уже идущий запрос
  return p.pulling = (async () => {
    try {
      const changed = new Map(); let more = true;
      while (more) { const r = await call(p, 'POST', `/projects/${p.id}/sync`, { cursor: p.cursor, limit: 100 }); r.changes.forEach(c => changed.set(c.objectId, c)); p.cursor = r.nextCursor; more = r.hasMore; }
      if (people) { p.members = (await call(p, 'GET', `/projects/${p.id}/members`)).items; p.showPeople?.(); }
      if (changed.size) await Promise.all(stack.filter(l => l.project === p).map(l => l.onChanges?.(changed)));
    } catch (e) {
      if (e.code === 'CURSOR_EXPIRED') { p.manifest = p.cursor = null; await load(p); await Promise.all(stack.filter(l => l.project === p).map(l => l.onChanges?.(null))); }
      else if (!['NETWORK', 'GONE'].includes(e.code)) console.error(e); // фоновая проверка: следующая попытка будет через 20 секунд
    } finally { p.pulling = null; }
  })();
}
const current = () => stack.findLast(l => l.project)?.project;
document.addEventListener('visibilitychange', () => { if (!document.hidden) pull(current(), true); });
addEventListener('online', () => pull(current(), true));
setInterval(() => { if (!document.hidden) pull(current()); }, 20_000);

// ---------- Вне проекта ----------
let refreshHome = () => {};
function home() {
  const body = h('div', { class: 'column' }), scroll = h('main', { class: 'scroll' }, body), bar = h('header', { class: 'bar home' });
  const tabs = { projects: ['Проекты', 'grid', showProjects], settings: ['Настройки', 'settings', showSettings] };
  const nav = h('nav', { class: 'nav', 'aria-label': 'Разделы' });
  const select = tab => {
    const [title, , show] = tabs[tab];
    bar.replaceChildren(h('div', { class: 'brand' }, mark(), heading(title)), tab === 'projects' ? iconButton('search', 'Поиск по всем проектам', globalSearch) : '');
    const button = t => h('button', { type: 'button', 'aria-current': t === tab && 'page', onclick: () => select(t) }, icon(tabs[t][1]), tabs[t][0]);
    nav.replaceChildren(button('projects'), h('span', { 'aria-hidden': 'true' }), button('settings'));
    refreshHome = tab === 'projects' ? () => show(body) : () => {};
    scroll.scrollTop = 0; show(body);
  };
  const el = screen(bar, scroll, nav);
  mount({ el }, 0); select('projects');
}
async function showProjects(body) {
  if (!body.querySelector('.tiles')) body.replaceChildren(skeleton(4, 'tile-grid'));
  try {
    const items = []; let cursor;
    do { const r = await api('GET', `/projects?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`); items.push(...r.items); cursor = r.nextCursor; } while (cursor);
    const add = h('button', { type: 'button', class: 'tile add', onclick: newProject }, h('span', { class: 'sign' }, icon('plus')), h('span', {}, 'Новый проект'));
    body.replaceChildren(...(items.length ? [] : [notice('Проектов пока нет', 'Откройте ссылку-приглашение от коллеги или создайте свой проект.')]), h('div', { class: 'tiles' }, items.map(p =>
      h('a', { class: 'tile', lang: 'ru', href: `#/p/${p.id}`, onclick: go(() => openProject(p.id)) }, h('span', { class: `sign ${tone(p.id)}`, 'aria-hidden': 'true' }, p.icon), h('span', {}, p.name))), add));
  } catch (e) { if (e.status === 401) return ended(); body.replaceChildren(failure(e, () => showProjects(body))); }
}
/** Обычный тап открывает слой, а Ctrl/⌘ и средняя кнопка — новую вкладку. */
const go = run => e => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); run(); };
function newProject() {
  const name = h('input', { class: 'input', name: 'name', required: true, maxlength: 120, autocomplete: 'off' }), osp = h('input', { type: 'checkbox', checked: true }), error = h('p', { class: 'error', role: 'alert' }), key = keyer();
  sheet('Новый проект', h('form', { class: 'form', onsubmit: e => { e.preventDefault(); busy(e.submitter, async () => {
    const input = { name: name.value.trim(), ...(osp.checked ? { preset: 'osp' } : {}) }, p = await api('POST', '/projects', { ...input, requestId: key(input) });
    await back(); refreshHome(); openProject(p.id);
  }, x => { error.textContent = x.message; }); } },
  h('label', {}, 'Название', name), h('label', { class: 'check' }, h('span', {}, osp, ' Набор ОСП: стартапы, программы и эксперты')), error, h('button', { class: 'btn main' }, 'Создать проект')), { first: name });
}
async function showSettings(body) {
  body.replaceChildren(skeleton(3));
  try {
    const { user, mcpUrl, connections } = await api('GET', '/me');
    const command = (label, text) => h('div', {}, h('small', { class: 'meta' }, label), h('div', { class: 'command' }, h('code', {}, text), iconButton('copy', `Скопировать: ${label}`, async () => toast(await copy(text) ? 'Скопировано' : 'Выделите текст и скопируйте вручную'))));
    body.replaceChildren(h('div', { class: 'settings' },
      h('section', {}, h('h2', {}, 'Аккаунт'), h('div', {}, h('strong', {}, user.name), h('p', {}, user.login))),
      h('section', {}, h('h2', {}, 'Подключить своего ассистента'), h('p', {}, 'Добавьте адрес в клиент с поддержкой MCP. Откроется эта страница, и вы подтвердите доступ. Ассистент действует от вашего имени и видит только ваши проекты.'),
        command('Адрес сервера', mcpUrl), command('Claude Code', `claude mcp add --transport http zamysel ${mcpUrl}`), command('Codex', `codex mcp add zamysel --url ${mcpUrl}`)),
      h('section', {}, h('h2', {}, 'Подключённые клиенты'), connections.length ? h('ul', { class: 'list' }, connections.map(c => h('li', {}, h('div', { class: 'row' }, h('div', {}, h('strong', {}, c.name), h('span', { class: 'meta' }, c.lastUsedAt ? `Последнее обращение: ${moment(c.lastUsedAt)}` : `Подключён ${moment(c.createdAt)}`)),
        h('button', { type: 'button', class: 'btn quiet', 'aria-label': `Отключить ${c.name}`, onclick: () => confirmSheet(`Отключить «${c.name}»?`, 'Клиент сразу потеряет доступ к проектам. Подключить его снова можно в любой момент.', 'Отключить', async () => { await api('DELETE', `/me/connections/${c.id}`); await back(); showSettings(body); }) }, 'Отключить'))))) : h('p', {}, 'Пока ни одного.')),
      h('section', {}, privacyLink(), h('button', { type: 'button', class: 'btn', onclick: e => busy(e.currentTarget, async () => { await api('POST', '/auth/logout'); sessionStorage.clear(); localStorage.clear(); me = null; location.replace('/'); }) }, 'Выйти'))));
  } catch (e) { if (e.status === 401) return ended(); body.replaceChildren(failure(e, () => showSettings(body))); }
}

// ---------- Поиск ----------
function searcher(out, input, scope, show) {
  let turn = 0, timer;
  const run = async () => {
    const text = input.value.trim(), mine = ++turn;
    if (!text) { out.replaceChildren(); return; }
    if (!out.querySelector('.list')) out.replaceChildren(h('div', { class: 'column' }, skeleton(4)));
    try {
      const r = await show.request({ mode: 'search', text, limit: 10, ...(scope ? { projectId: scope.id } : {}) });
      if (mine !== turn) return; // пришёл ответ на прошлый запрос
      const hint = r.degraded ? 'Поиск по смыслу сейчас недоступен. Показаны совпадения по словам.' : r.weak ? 'Точного ответа, похоже, нет. Вот самое близкое.' : r.indexing ? 'Недавние изменения ещё обрабатываются, часть результатов может появиться позже.' : '';
      out.replaceChildren(h('div', { class: 'column' }, hint && h('p', { class: 'hint' }, hint), h('p', { class: 'sr', role: 'status' }, `Результатов: ${r.items.length}`),
        r.items.length ? h('ul', { class: 'list' }, r.items.map(i => h('li', {}, h('a', { class: 'row', href: `#/p/${i.projectId}/o/${i.id}`, onclick: go(() => openObject(project(i.projectId), i.id)) }, icon(i.type), h('div', {}, h('strong', {}, i.title), h('p', {}, i.snippet),
          h('span', { class: 'meta' }, [!scope && i.projectName, scope ? typeLabel(scope, i.type) : PLURAL_ONE[i.type] ?? i.type, i.source.page && `стр. ${i.source.page}`, i.source.checkedAt && `проверено ${day(i.source.checkedAt)}`].filter(Boolean).join(' · ')))))))
          : notice('Ничего не нашлось', 'Попробуйте описать иначе: поиск понимает смысл, а не только точные слова.')));
      out.scrollTop = 0;
    } catch (e) { if (mine === turn && e.code !== 'GONE') { if (e.status === 401) return ended(); out.replaceChildren(failure(e, run)); } }
  };
  return { run, later: () => { clearTimeout(timer); timer = setTimeout(run, 300); }, stop: () => { turn++; clearTimeout(timer); out.replaceChildren(); } };
}
const PLURAL_ONE = { node: 'Нода', node_template: 'Шаблон', shared_context: 'Общий контекст', note: 'Заметка', task: 'Задача', file: 'Файл', startup: 'Стартап', expert: 'Эксперт', program: 'Программа', skill: 'Навык' };
function globalSearch() {
  const input = h('input', { type: 'search', placeholder: 'Искать во всех проектах', 'aria-label': 'Искать во всех проектах', enterkeyhint: 'search', autocomplete: 'off', maxlength: 1000 }), out = h('main', { class: 'scroll' });
  const s = searcher(out, input, null, { request: q => api('POST', '/query', q) });
  input.addEventListener('input', s.later);
  const el = screen(h('header', { class: 'bar' }, iconButton('back', 'Назад', () => back()), h('form', { role: 'search', onsubmit: e => { e.preventDefault(); s.run(); input.blur(); } }, input, iconButton('close', 'Очистить', () => { input.value = ''; s.stop(); input.focus(); }))), out);
  open({ el, first: input, escape: true, onClose: s.stop, onEvict: s.run });
}

// ---------- Внутри проекта ----------
function openProject(id, depth) {
  const p = project(id), body = h('div', {}), scroll = h('main', { class: 'scroll' }, body), found = h('div', { class: 'found', hidden: true });
  const title = heading('Проект'), switcher = h('button', { type: 'button', class: 'view-title', 'aria-haspopup': 'dialog', onclick: () => viewMenu() }, title, icon('chevron'));
  const people = h('div', { class: 'people', role: 'group', 'aria-label': 'Участники' });
  const input = h('input', { type: 'search', placeholder: 'Спросить у проекта', 'aria-label': 'Поиск по смыслу в проекте', enterkeyhint: 'search', autocomplete: 'off', maxlength: 1000 });
  const s = searcher(found, input, p, { request: q => call(p, 'POST', '/query', q) });
  const clear = iconButton('close', 'Очистить поиск', () => { back(); }, { hidden: true });
  let results = null;
  // Результаты лежат поверх представления, поэтому после очистки оно остаётся на прежнем месте.
  const typed = () => {
    if (input.value.trim() && !results) {
      found.hidden = clear.hidden = false;
      results = open({ covers: body, host: el, escape: true, first: input, onClose: () => { results = null; s.stop(); input.value = ''; found.hidden = clear.hidden = true; } });
      results.focus = title; // клавиатура после очистки не открывается снова
    } else if (!input.value.trim() && results) { back(); return; }
    s.later();
  };
  input.addEventListener('input', typed);
  const middle = h('div', { class: 'scroll middle' }, scroll, found);
  const tabs = h('nav', { class: 'project-tabs', 'aria-label': 'Представления проекта' });
  const brand = h('button', { type:'button', class:'brand', onclick: () => back(results ? 2 : 1) }, mark(), h('span', {}, 'Замысел'));
  const el = screen(h('div', { class: 'workspace-header' },
    h('header', { class: 'bar' }, iconButton('back', 'К проектам', () => back(results ? 2 : 1)), switcher, brand, tabs, people, iconButton('history', 'История проекта', () => activity(p)))), middle,
    h('div', { class: 'ask' }, h('form', { role: 'search', onsubmit: e => { e.preventDefault(); if (input.value.trim()) { s.run(); input.blur(); } } }, icon('search'), input, clear)));

  let view, state = [];
  p.showPeople = () => people.replaceChildren(...p.members.map(m => h('button', { type: 'button', 'aria-label': `${m.displayName}${m.role === 'owner' ? ', владелец' : ''}`, onclick: () => memberSheet(p, m) }, avatar(m))),
    ...(p.manifest.permissions.includes('invite') ? [h('button', { type: 'button', 'aria-label': 'Пригласить участника', onclick: () => inviteSheet(p) }, h('span', { class: 'avatar add' }, icon('plus')))] : []));
  function viewMenu() {
    if (!view) return;
    const layer = sheet('Представления', []);
    const menu = layer.el.querySelector('.sheet'); menu.classList.add('menu');
    menu.replaceChildren(...p.manifest.views.map(v => h('button', { type: 'button', class: 'row', 'aria-current': v.id === view.id && 'true', onclick: async () => { await back(); choose(v); } }, h('span', {}, v.title), v.id === view.id && icon('check'))));
    menu.querySelector('[aria-current]').focus();
  }
  function choose(v) {
    p.fleet?.cancel();
    tabs.replaceChildren(...p.manifest.views.map(tab => h('button', { type: 'button', 'aria-current': v.id === tab.id && 'page',
      onclick: async () => { if (results) await back(); choose(tab); } }, icon(({ wiki: 'note', tasks: 'task', nodes: 'node', startups: 'startup', experts: 'expert', kanban: 'grid' })[tab.id]), tab.title)));
    view = v; localStorage.setItem(`view:${p.id}`, v.id); title.textContent = v.title; document.title = `${v.title} · ${p.manifest.name}`; state = []; scroll.scrollTop = 0; body.replaceChildren(h('div', { class: 'column' }, skeleton())); show(); }

  // Канбан читает каждую колонку отдельно, поэтому длинная колонка не вытесняет соседние.
  const parts = async () => {
    if (view.layout !== 'kanban') return [{}];
    return (await schema(p, view.types[0])).fields[view.groupBy].options.map(o => ({ label: o.label, value: o.value, filters: { types: view.types, [view.groupBy]: [o.value] } }));
  };
  const fetchPart = async (part, limit, cursor) => call(p, 'POST', '/query', { mode: 'list', projectId: p.id, view: view.id, limit, ...(part.filters ? { filters: part.filters } : {}), ...(cursor ? { cursor } : {}) });
  async function show() {
    const asked = view;
    if (asked.id === 'nodes') return nodePanel(p).render(body);
    try {
      const next = await Promise.all((await parts()).map(async (part, i) => ({ ...part, ...await fetchPart(part, Math.min(100, Math.max(20, state[i]?.items.length ?? 0))) })));
      if (asked !== view) return; // представление уже сменили
      state = next; paint();
    } catch (e) { if (asked === view && e.code !== 'GONE') body.replaceChildren(h('div', { class: 'column' }, failure(e, () => { body.replaceChildren(h('div', { class: 'column' }, skeleton())); show(); }))); }
  }
  const more = part => part.nextCursor && h('div', { class: 'more' }, h('button', { type: 'button', class: 'btn', onclick: e => busy(e.currentTarget, async () => {
    const asked = view, r = await fetchPart(part, 20, part.nextCursor);
    if (asked === view && state.includes(part)) { part.items.push(...r.items); part.nextCursor = r.nextCursor; paint(); }
  }) }, 'Показать ещё'));
  function paint() {
    const focused = document.activeElement?.getAttribute?.('href'), shelf = body.querySelector('.board')?.scrollLeft;
    const total = state.reduce((n, s) => n + s.items.length, 0), partial = state.some(s => s.nextCursor), create = view.types.filter(t => t !== 'skill');
    const bar = h('div', { class: 'toolbar' }, h('span', {}, total ? `${partial ? 'Показано' : 'Всего'}: ${total}` : ''), h('button', { type: 'button', class: 'btn quiet', onclick: () => create.length > 1 ? chooseType(p, create) : create[0] === 'file' ? upload(p) : edit(p, create[0]) }, 'Добавить'));
    if (view.layout === 'kanban') body.replaceChildren(h('div', { class: 'column' }, bar), h('div', { class: 'board', tabindex: '0', role: 'group', 'aria-label': 'Колонки канбана' }, state.map(s => h('section', { 'aria-label': s.label }, h('h2', {}, icon(s.value), s.label, h('span', {}, `${s.items.length}${s.nextCursor ? '+' : ''}`)),
      s.items.length ? h('ul', { class: 'list' }, s.items.map(o => row(p, o))) : h('p', { class: 'empty' }, 'Пусто'), more(s)))));
    else body.replaceChildren(h('div', { class: 'column' }, bar, total ? h('ul', { class: 'list' }, state[0].items.map(o => row(p, o))) : notice('Здесь пока пусто', view.layout === 'wiki' ? 'Добавьте заметку или файл. Ассистент тоже может записать сюда материалы.' : 'Добавьте первую запись здесь или попросите ассистента.'), more(state[0])));
    if (shelf) body.querySelector('.board').scrollLeft = shelf;
    if (focused) body.querySelector(`[href="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }
  async function start() {
    body.replaceChildren(h('div', { class: 'column' }, skeleton()));
    try { await load(p); p.showPeople(); brand.lastChild.textContent = p.manifest.name; brand.title = p.manifest.name;
      const saved = localStorage.getItem(`view:${p.id}`) ?? (matchMedia('(min-width: 62rem)').matches ? 'nodes' : 'wiki'), views = p.manifest.views; choose(views.find(v => v.id === saved) ?? views[0]); }
    catch (e) { if (e.code !== 'GONE') body.replaceChildren(h('div', { class: 'column' }, failure(e, start))); }
  }
  const layer = { el, project: p, onChanges: changed => { if (view && (view.id === 'nodes' || !changed || [...changed.values()].some(c => view.types.includes(c.type)))) return show(); }, onClose: () => { p.fleet?.cancel(); s.stop(); document.title = 'Физтех.Замысел'; } };
  if (depth) mount(layer, depth); else open(layer, `#/p/${id}`);
  start(); if (p.cursor) pull(p, true);
}
function about(p, o) {
  const f = o.fields;
  if (o.type === 'task') return f.dueDate ? `${isPast(f.dueDate) && f.status !== 'done' ? 'Срок прошёл' : 'Срок'} ${day(f.dueDate)}` : 'Без срока';
  if (o.type === 'program') return f.deadline ? `${isPast(f.deadline) ? 'Приём завершён' : 'Приём заявок до'} ${day(f.deadline)}` : 'Срок приёма неизвестен';
  if (o.type === 'file') return [f.mime === 'application/pdf' ? 'PDF' : 'Текст', f.size && size(f.size), f.description].filter(Boolean).join(' · ');
  if (o.type === 'startup') return [f.stage, f.request].filter(Boolean).join(' · ');
  return f.competencies ?? f.summary ?? '';
}
function row(p, o) {
  const who = o.type === 'task' && o.fields.assigneeId, m = who && person(p, who), status = o.type === 'task' ? o.fields.status : null;
  return h('li', {}, h('a', { class: `row${status === 'done' ? ' is-done' : ''}`, href: `#/p/${p.id}/o/${o.id}`, onclick: go(() => openObject(p, o.id)) }, icon(status ?? o.type),
    h('div', {}, h('strong', {}, o.title), about(p, o) && h('p', {}, about(p, o)), h('span', { class: 'sr' }, [status ? STATUS[status] : typeLabel(p, o.type), m && `исполнитель ${m.displayName}`].filter(Boolean).join(', '))), m && avatar(m, true)));
}
const STATUS = { todo: 'К работе', doing: 'В работе', blocked: 'Есть препятствие', done: 'Готово' };

function memberSheet(p, m) {
  const mine = m.memberId === p.manifest.selfMemberId, canRemove = p.manifest.permissions.includes('manage_members') && !mine;
  sheet(m.displayName, [h('p', {}, `${m.role === 'owner' ? 'Владелец проекта' : 'Участник проекта'}${mine ? '. Это вы' : ''}.`), canRemove && h('button', { type: 'button', class: 'btn danger wide', onclick: () => confirmSheet('Отозвать доступ?', `${m.displayName} сразу потеряет доступ к проекту, включая подключённых ассистентов. Задачи и история останутся.`, 'Отозвать доступ', async () => {
    await call(p, 'DELETE', `/projects/${p.id}/members/${m.memberId}`); await back(2); toast('Доступ отозван'); pull(p, true);
  }) }, 'Отозвать доступ')]);
}
function inviteSheet(p) {
  const id = newId(), error = h('p', { class: 'error', role: 'alert' }), box = h('div', { class: 'linkbox' });
  const make = h('button', { type: 'button', class: 'btn main wide', onclick: e => busy(e.currentTarget, async () => {
    const i = await call(p, 'POST', `/projects/${p.id}/invites`, { requestId: id }), field = h('input', { class: 'input', readonly: true, value: i.url, 'aria-label': 'Ссылка-приглашение', onfocus: x => x.currentTarget.select() });
    box.replaceChildren(field, h('button', { type: 'button', class: 'btn main wide', onclick: async () => { if (await copy(i.url)) toast('Ссылка скопирована'); else { field.focus(); toast('Скопируйте выделенную ссылку'); } } }, icon('copy'), 'Скопировать ссылку'),
      h('button', { type: 'button', class: 'btn quiet', onclick: x => busy(x.currentTarget, async () => { await call(p, 'DELETE', `/projects/${p.id}/invites/${i.inviteId}`); await back(); toast('Ссылка отозвана'); }) }, 'Отозвать ссылку'));
    field.focus();
  }, x => { error.textContent = x.message; }) }, 'Получить ссылку');
  box.append(make);
  sheet('Пригласить в проект', [h('p', {}, 'Ссылка сработает один раз и действует 48 часов. Отправьте её человеку лично.'), error, box], { onClose: () => pull(p, true) });
}
function activity(p, o) {
  const list = h('ul', { class: 'list log' }), foot = h('div', { class: 'more' }), layer = sheet(o ? 'История объекта' : 'История', skeleton(), {});
  layer.box.classList.add('flush');
  const next = async cursor => {
    try {
      await load(p);
      const r = await call(p, 'GET', `/projects/${p.id}/activity?limit=30${o ? `&objectId=${o.id}` : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      list.append(...r.items.map(e => {
        const inner = [h('span', { class: `avatar ${tone(e.actor.memberId)}`, 'aria-hidden': 'true' }, initials(e.actor.displayName)), h('div', {}, h('strong', {}, e.actor.displayName), h('p', {}, e.summary), h('span', { class: 'meta' }, [!o && e.object && `«${e.object.title}»`, moment(e.at), CHANNEL[e.channel]].filter(Boolean).join(' · ')))];
        return h('li', {}, e.object && !e.object.deleted && !o ? h('a', { class: 'row', href: `#/p/${p.id}/o/${e.object.id}`, onclick: go(() => openObject(p, e.object.id)) }, inner) : h('div', { class: 'row' }, inner));
      }));
      foot.replaceChildren(r.nextCursor ? h('button', { type: 'button', class: 'btn', onclick: x => busy(x.currentTarget, () => next(r.nextCursor)) }, 'Показать раньше') : '');
      layer.box.replaceChildren(list.children.length ? list : notice('Событий пока нет'), foot);
    } catch (e) { if (e.code !== 'GONE') layer.box.replaceChildren(failure(e, () => next(cursor))); }
  };
  next();
}

// ---------- Карточка: одна для всех типов, поля берутся из схемы ----------
function openObject(p, id, depth) {
  const body = h('article', { class: 'column card' }, skeleton(4)), kind = heading('Карточка', 'p'), editBtn = iconButton('edit', 'Изменить', () => edit(p, o.type, o, def), { hidden: true });
  const el = screen(h('header', { class: 'bar' }, iconButton('back', 'Назад', () => back()), kind, editBtn), h('main', { class: 'scroll' }, body));
  let o, def, alive = true; const pages = { at: undefined };
  async function show() {
    try {
      await load(p);
      const fresh = await call(p, 'GET', `/projects/${p.id}/objects/${id}`), d = await schema(p, fresh.type);
      if (!alive) return;
      o = fresh; def = d; kind.textContent = def.label; editBtn.hidden = def.ownerOnly && p.manifest.role !== 'owner'; paint();
    } catch (e) {
      if (!alive || e.code === 'GONE') return;
      editBtn.hidden = true;
      body.replaceChildren(e.status === 404 ? notice('Объект недоступен', 'Он удалён, или ссылка ведёт не туда.', h('button', { type: 'button', class: 'btn', onclick: () => back() }, 'Назад')) : failure(e, show));
    }
  }
  const save = (patch, button, error) => busy(button, async () => {
    await mutate(p, { op: 'patch', objectId: id, baseVersion: o.version, patch: { fields: patch } }); await show(); pull(p);
  }, async e => {
    const now = e.code === 'VERSION_CONFLICT' && e.details.conflicts[0].current;
    await show(); (body.querySelector('.quick .error') ?? error).textContent = now === false ? e.message : 'Значение успели изменить. Показано актуальное, выберите ещё раз, если нужно другое.';
  });
  function quick() {
    const error = h('p', { class: 'error', role: 'alert' }), status = def.fields.status, who = def.fields.assigneeId;
    const select = h('select', { class: 'input', 'aria-label': who.label, onchange: e => save({ assigneeId: e.currentTarget.value || null }, e.currentTarget, error) }, memberOptions(p, o.fields.assigneeId));
    return h('section', { class: 'quick form' }, h('div', { class: 'choices', role: 'group', 'aria-label': status.label }, status.options.map(x => h('button', { type: 'button', class: 'choice', 'aria-pressed': String(o.fields.status === x.value), onclick: e => { if (o.fields.status !== x.value) save({ status: x.value }, e.currentTarget, error); } }, icon(x.value), x.label))), h('label', {}, who.label, select), error);
  }
  function linkContext() {
    const relation = o.type === 'task' ? 'about' : 'context';
    const input = h('input', { type: 'search', 'aria-label': o.type === 'task' ? 'Найти контекст задачи' : 'Найти материал', maxlength: 1000, required: true });
    const results = h('div', { 'aria-live': 'polite' }), error = h('p', { class: 'error', role: 'alert' });
    const search = h('button', { type: 'submit', class: 'btn' }, 'Найти');
    let active = true;
    const form = h('form', { class: 'form', onsubmit: e => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      error.textContent = '';
      busy(search, async () => {
        results.replaceChildren(skeleton(2));
        const found = await call(p, 'POST', '/query', { mode: 'search', projectId: p.id, text, limit: 10 });
        if (!active) return;
        const linked = new Set(o.links.filter(link => link.relation === relation).map(link => link.toId));
        const items = found.items.filter(item => item.id !== id && !linked.has(item.id));
        results.replaceChildren(items.length ? h('ul', { class: 'list' }, items.map(item =>
          h('li', {}, h('button', { type: 'button', class: 'row', onclick: e => busy(e.currentTarget, async () => {
            await mutate(p, { op: 'link', objectId: id, baseVersion: o.version, relation, toId: item.id });
            if (active) await back();
            await show();
            pull(p);
          }, failure => { error.textContent = failure.message; }) },
          icon(item.type), h('div', {}, h('strong', {}, item.title), h('p', {}, typeLabel(p, item.type)))))))
          : notice('Подходящего контекста нет'));
      }, failure => { results.replaceChildren(); error.textContent = failure.message; });
    } }, h('label', {}, 'Заметка, файл или другой объект проекта', input), search, error, results);
    sheet('Связать с контекстом', form, { first: input, project: p, onClose: () => { active = false; } });
  }
  function handoff() {
    const url = target => new URL(`#/p/${p.id}/o/${target}`, location.href).href;
    const links = o.links.filter(link => link.relation === 'about');
    const node = o.links.find(l => l.relation === 'routed_to');
    const lines = [
      o.title, url(o.id),
      `Статус: ${STATUS[o.fields.status] ?? o.fields.status}`,
      `Исполнитель: ${person(p, o.fields.assigneeId)?.displayName ?? (o.fields.assigneeId ? 'Бывший участник' : 'Не назначен')}`,
      node && `Нода: ${node.title} — ${url(node.toId)}`,
      o.fields.result && `Результат: ${o.fields.result}`,
      o.fields.dueDate && `Срок: ${day(o.fields.dueDate)}`,
      links.length && ['\nКонтекст', ...links.map(link => `• ${link.title} — ${url(link.toId)}`)].join('\n'),
    ];
    const text = lines.filter(Boolean).join('\n');
    const field = h('textarea', { class: 'input', rows: 8, readonly: true, 'aria-label': 'Сводка задачи' });
    field.value = text;
    sheet('Передать задачу', h('div', { class: 'form' }, field,
      h('button', { type: 'button', class: 'btn main', onclick: async () => {
        if (await copy(text)) toast('Сводка скопирована');
        else { field.focus(); field.select(); toast('Скопируйте выделенный текст'); }
      } }, icon('copy'), 'Скопировать сводку')), { project: p });
  }
  function paint() {
    const isTask = o.type === 'task', skip = isTask ? ['status', 'assigneeId'] : o.file ? ['mime', 'size'] : [];
    const groups = Object.create(null);
    const extra = nodePanel(p).controls(o);
    const unlink = l => !editBtn.hidden && l.toId && ['about','context'].includes(l.relation) &&
      iconButton('close', 'Убрать связь с «' + l.title + '»', e => busy(e.currentTarget, async () => {
        await mutate(p, { op:'unlink', objectId:id, baseVersion:o.version, relation:l.relation, toId:l.id });
        await show(); pull(p);
      }));
    for (const l of o.links) (groups[def.relations[l.relation]?.label ?? l.relation] ??= []).push({ id: l.toId, ...l });
    for (const l of o.incoming) (groups[PLURAL[l.type] ?? typeLabel(p, l.type)] ??= []).push({ id: l.fromId, ...l });
    const name = el => el.getAttribute('aria-label') ?? el.getAttribute('href') ?? el.textContent, focus = body.contains(document.activeElement) && name(document.activeElement);
    body.replaceChildren(h('h1', {}, o.title), ...o.sources.map(source), isTask ? quick() : '',
      ...Object.entries(def.fields).filter(([k]) => !skip.includes(k) && o.fields[k] !== undefined && o.fields[k] !== null && o.fields[k] !== '').map(([k, f]) => h('section', {}, h('h2', {}, f.label), value(p, f, o.fields[k]))),
      o.file ? filePart(p, o, pages, () => alive) : '',
      (isTask || def.relations.context || extra.length) && h('div', { class: 'actions' },
        extra,
        !editBtn.hidden && (def.relations.about || def.relations.context) && h('button', { type: 'button', class: 'btn', onclick: linkContext }, 'Связать с контекстом'),
        isTask && h('button', { type: 'button', class: 'btn', onclick: handoff }, 'Передать задачу')),
      ...Object.entries(groups).map(([label, items]) => h('section', {}, h('h2', {}, label), h('ul', { class: 'list' }, items.map(l => h('li', {class:'linked'}, h('a', { class: 'row', href: `#/p/${p.id}/o/${l.id}`, onclick: go(() => openObject(p, l.id)) }, icon(l.type), h('div', {}, h('strong', {}, l.title))), unlink(l)))))),
      h('section', {}, h('p', { class: 'meta' }, `Обновлено ${moment(o.updatedAt)}${person(p, o.updatedBy) ? ` · ${person(p, o.updatedBy).displayName}` : ''}`), h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', onclick: () => activity(p, o) }, icon('history'), 'История'),
        !editBtn.hidden && h('button', { type: 'button', class: 'btn danger', onclick: () => confirmSheet(`Удалить «${o.title}»?`, 'Объект исчезнет у всех участников. Запись об удалении останется в истории.', 'Удалить', async () => { await mutate(p, { op: 'delete', objectId: id, baseVersion: o.version }); await back(2); toast('Удалено'); pull(p); }) }, 'Удалить'))));
    if (focus) [...body.querySelectorAll('button, select, a')].find(el => name(el) === focus)?.focus({ preventScroll: true });
  }
  const layer = { el, first: kind, project: p, escape: true, onChanges: changed => { if (!changed || [...changed].some(([k, c]) => k !== id || c.version > (o?.version ?? 0))) return show(); }, onClose: () => { alive = false; } };
  if (depth) mount(layer, depth); else open(layer, `#/p/${p.id}/o/${id}`);
  show();
}
function source(s) {
  const stale = s.status === 'unverified', name = [s.url ? outLink(s.url, s.source) : s.source, s.trusted ? ' (доверенный источник)' : ''];
  return h('p', { class: `source${stale ? ' stale' : ''}` }, icon(stale ? 'alert' : 'check'), h('span', {}, name, stale ? `. Сейчас недоступен, показана версия, проверенная ${day(s.checkedAt)}` : `, проверено ${day(s.checkedAt)}`));
}
function value(p, f, v) {
  if (f.type === 'markdown') return markdown(v);
  if (f.type === 'date') return h('p', {}, day(v));
  if (f.type === 'datetime') return h('p', {}, moment(v));
  if (f.type === 'member') return h('p', {}, person(p, v)?.displayName ?? 'Бывший участник');
  if (f.type === 'enum') return h('p', {}, f.options?.find(x => x.value === v)?.label ?? v);
  if (f.type === 'boolean') return h('p', {}, v ? 'Да' : 'Нет');
  if (f.type === 'url') return h('p', {}, outLink(v, v));
  return h('p', { class: 'text' }, Array.isArray(v) ? v.join(', ') : String(v));
}
const memberOptions = (p, id) => [h('option', { value: '', selected: !id }, 'Не назначен'), id && !person(p, id) && h('option', { value: id, selected: true, disabled: true }, 'Бывший участник'), ...p.members.map(m => h('option', { value: m.memberId, selected: m.memberId === id }, m.displayName))];
function filePart(p, o, pages, alive) {
  const box = h('section', {}), path = `/projects/${p.id}/files/${o.id}`;
  const show = async page => {
    try {
      const f = await call(p, 'GET', `${path}${page ? `?page=${page}` : ''}`);
      if (!alive()) return;
      pages.at = page;
      const wait = ['pending', 'processing'].includes(f.status);
      box.replaceChildren(h('h2', {}, f.pageCount > 1 ? `Текст, страница ${f.page} из ${f.pageCount}` : 'Текст'),
        wait ? h('p', { class: 'meta', role: 'status' }, 'Извлекаем текст. Файл уже можно скачать.') : f.text === null ? h('p', { class: 'source stale' }, icon('alert'), h('span', {}, f.explanation)) : h('div', { class: 'page' }, f.mime === 'text/markdown' ? markdown(f.text) : h('p', { class: 'text' }, f.text)),
        f.pageCount > 1 ? h('div', { class: 'pager' }, h('button', { type: 'button', class: 'btn quiet', disabled: f.page === 1, onclick: e => busy(e.currentTarget, () => show(f.page - 1)) }, 'Назад'), h('button', { type: 'button', class: 'btn quiet', disabled: !f.nextPage, onclick: e => busy(e.currentTarget, () => show(f.nextPage)) }, 'Дальше')) : '',
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', onclick: e => busy(e.currentTarget, async () => { const { downloadUrl } = await call(p, 'GET', `${path}?download=1`); h('a', { href: new URL(downloadUrl).pathname, download: '' }).click(); }) }, icon('download'), `Скачать, ${size(f.size)}`),
          f.status === 'failed' && !['NO_TEXT', 'TOO_LONG'].includes(f.reason) && h('button', { type: 'button', class: 'btn', onclick: e => busy(e.currentTarget, async () => { await call(p, 'POST', `${path}/retry`); await show(); }) }, 'Обработать ещё раз')));
      if (wait) setTimeout(() => alive() && box.isConnected && show(page), 1500);
    } catch (e) { if (e.code !== 'GONE') box.replaceChildren(failure(e, () => show(page))); }
  };
  box.append(skeleton(1)); show(pages.at); return box;
}

// ---------- Создание и правка ----------
function chooseType(p, types) {
  sheet('Что добавить?', h('ul', { class: 'list' }, types.map(t => h('li', {}, h('button', { type: 'button', class: 'row', onclick: async () => { await back(); if (t === 'file') upload(p); else edit(p, t); } }, icon(t), h('div', {}, h('strong', {}, typeLabel(p, t)), h('p', {}, p.manifest.types.find(x => x.type === t)?.description)))))));
}
async function edit(p, type, o, def, initial = {}) {
  try { def ??= await schema(p, type); } catch (e) { if (e.code !== 'GONE') toast(e.message); return; }
  const key = `draft:${p.id}:${o?.id ?? type}`, saved = JSON.parse(sessionStorage.getItem(key) ?? 'null'), draft = saved && Object.keys(saved.values).length ? saved : null, base = { title: o?.title ?? '', ...(o?.fields ?? {}) }, controls = {}, disputes = {};
  let version = draft?.version ?? o?.version; const requestKey = keyer();
  const fields = { title: { type: 'text', label: 'Название', required: true }, ...def.fields }, error = h('p', { class: 'error', role: 'alert' });
  const read = (f, c) => f.type === 'boolean' ? c.checked : f.type === 'number' ? (c.value === '' ? null : Number(c.value)) : f.type === 'tags' ? (c.value.trim() ? c.value.split(',').map(x => x.trim()).filter(Boolean) : null) : f.type === 'datetime' ? (c.value ? new Date(c.value).toISOString() : null) : c.value.trim() === '' ? null : c.value;
  const write = (f, c, v) => { if (f.type === 'boolean') c.checked = !!v; else if (f.type === 'datetime') { const d = v && new Date(v); c.value = d ? new Date(d - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : ''; } else c.value = Array.isArray(v) ? v.join(', ') : v ?? ''; };
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const changed = () => Object.fromEntries(Object.entries(controls).map(([k, c]) => [k, k === 'title' ? c.value.replace(/\s+/g, ' ').trim() : read(fields[k], c)]).filter(([k, v]) => !same(v, fields[k].type === 'boolean' && !(k in base) ? false : base[k])));
  const control = (k, f) => {
    const a = { class: `input${f.type === 'markdown' ? ' tall' : ''}`, name: k, required: f.required };
    if (f.type === 'enum') return h('select', a, !f.required && h('option', { value: '' }, 'Не указано'), f.options.map(x => h('option', { value: x.value }, x.label)));
    if (f.type === 'member') return h('select', a, memberOptions(p, base[k]));
    if (f.type === 'boolean') return h('input', { type: 'checkbox', name: k });
    if (['date', 'number', 'url'].includes(f.type)) return h('input', { ...a, type: f.type, step: f.type === 'number' ? 'any' : undefined });
    if (f.type === 'datetime') return h('input', { ...a, type: 'datetime-local' });
    return h('textarea', { ...a, rows: f.type === 'markdown' ? 6 : 1, ...(k === 'title' ? { maxlength: 300 } : {}) });
  };
  const rows = Object.entries(fields).filter(([, f]) => !f.readOnly).map(([k, f]) => {
    const c = controls[k] = control(k, f);
    write(f, c, draft && k in draft.values ? draft.values[k] : (k in base && (o || base[k])) ? base[k] : o ? null : initial[k] ?? f.default);
    disputes[k] = h('div', { class: 'dispute', hidden: true });
    return h('div', { class: 'field' }, h('label', {}, f.label, c), f.description && h('small', {}, f.description), disputes[k]);
  });
  const submit = h('button', { class: 'btn main wide' }, o ? 'Сохранить' : 'Создать');
  const form = h('form', { class: 'form column', oninput: () => sessionStorage.setItem(key, JSON.stringify({ version, values: changed() })), onsubmit: e => { e.preventDefault(); busy(submit, send, failed); } },
    draft && h('p', { class: 'source stale' }, icon('alert'), h('span', {}, 'Восстановлены несохранённые правки. ', h('button', { type: 'button', class: 'btn quiet', onclick: async () => { sessionStorage.removeItem(key); await back(); edit(p, type, o, def); } }, 'Убрать их'))), rows, error, submit);
  async function send() {
    error.textContent = '';
    const { title, ...rest } = changed();
    if (o && title === undefined && !Object.keys(rest).length) { sessionStorage.removeItem(key); await back(); return; }
    const op = o ? { op: 'patch', objectId: o.id, baseVersion: version, patch: { ...(title === undefined ? {} : { title: title ?? '' }), ...(Object.keys(rest).length ? { fields: rest } : {}) } }
      : { op: 'create', object: { type, title: title ?? '', fields: Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== null)) } };
    const r = await mutate(p, op, requestKey(op));
    sessionStorage.removeItem(key); await back(); toast('Сохранено');
    if (!o) openObject(p, r.objectId);
    pull(p);
  }
  function failed(e) {
    error.textContent = e.message;
    if (e.code !== 'VERSION_CONFLICT') return;
    version = e.details.currentVersion;
    for (const c of e.details.conflicts) {
      const k = c.path.replace(/^fields\./, ''), box = disputes[k]; base[k] = c.current ?? undefined; if (!box) continue;
      box.hidden = false;
      box.replaceChildren(h('strong', {}, 'Пока вы редактировали, поле изменили. Сейчас в проекте:'), c.current === null ? h('p', {}, 'Пусто') : fields[k].type === 'markdown' ? h('p', { class: 'text' }, c.current) : value(p, fields[k], c.current),
        h('button', { type: 'button', class: 'btn', onclick: () => { write(fields[k], controls[k], c.current); box.hidden = true; controls[k].focus(); } }, 'Взять это значение'));
    }
    error.textContent = 'Ваш текст на месте. Сравните спорные поля и сохраните ещё раз: останется то, что в форме.';
    form.querySelector('.dispute:not([hidden])')?.scrollIntoView({ block: 'center' });
  }
  open({ el: screen(h('header', { class: 'bar' }, iconButton('close', 'Закрыть', () => back()), heading(o ? 'Изменить' : def.label), ''), h('main', { class: 'scroll' }, form)), project: p, escape: true, first: o ? undefined : controls.title });
}
function upload(p) {
  const MIME = { pdf: 'application/pdf', md: 'text/markdown', markdown: 'text/markdown', txt: 'text/plain' }, id = newId(), error = h('p', { class: 'error', role: 'alert' });
  const input = h('input', { class: 'input', type: 'file', accept: '.pdf,.md,.markdown,.txt', required: true });
  sheet('Загрузить файл', h('form', { class: 'form', onsubmit: e => { e.preventDefault(); error.textContent = ''; busy(e.submitter, async () => {
    const f = input.files[0], mime = MIME[f.name.split('.').pop().toLowerCase()], max = p.manifest.limits.fileBytes;
    if (!mime) throw new ApiError(422, { code: 'TYPE', message: 'Поддерживаются PDF, Markdown и текст.' });
    if (!f.size || f.size > max) throw new ApiError(422, { code: 'SIZE', message: f.size ? `Файл больше ${size(max)}. Разделите его на части.` : 'Файл пустой.' });
    const up = await call(p, 'POST', `/projects/${p.id}/files/prepare`, { name: f.name, mime, size: f.size, requestId: id });
    const sent = await fetch(new URL(up.url).pathname, { method: 'PUT', body: f }).catch(() => null);
    if (!sent?.ok) throw new ApiError(0, { code: 'NETWORK', message: 'Файл не передан. Проверьте интернет и повторите.' });
    const { fileId } = await call(p, 'POST', `/projects/${p.id}/files/complete`, { uploadId: up.uploadId, requestId: id });
    await back(); toast('Файл загружен'); openObject(p, fileId); pull(p);
  }, x => { error.textContent = x.message; }); } }, h('label', {}, 'PDF, Markdown или текст', input, h('small', {}, `Не больше ${size(p.manifest.limits.fileBytes)}. Содержимое увидят все участники проекта.`)), error, h('button', { class: 'btn main wide' }, 'Загрузить')));
}

// ---------- Вход, приглашение, подключение клиента ----------
const privacyLink = () => h('a', { class: 'privacy-link', href: '/privacy.html', target: '_blank', rel: 'noopener' }, 'Политика конфиденциальности');
const gate = (title, ...kids) => { stack.length = 0; const t = heading(title); root.replaceChildren(h('div', { class: 'screen' }, h('main', { class: 'scroll' }, h('div', { class: 'gate' }, mark(), t, kids)))); t.focus(); };
function credentials(token, done) {
  let fresh = !!token;
  const box = h('div', {}), field = (label, name, a, hint) => h('label', {}, label, h('input', { class: 'input', name, required: true, ...a }), hint && h('small', {}, hint));
  const url = new URL(location.href), failed = url.searchParams.get('signin_error') === '1';
  if (failed) { url.searchParams.delete('signin_error'); history.replaceState(history.state, '', url); }
  const social = h('div', { class: 'form social-sign-in', hidden: true, role: 'group', 'aria-label': 'Вход через другие сервисы' });
  api('GET', '/auth/providers').then(({ providers }) => {
    const labels = { github: 'GitHub', google: 'Google' };
    const query = new URLSearchParams({ return_to: url.pathname + url.search + url.hash });
    social.replaceChildren(...providers.map(p =>
      h('a', { class: 'btn wide', href: `/auth/social/${p}/start?${query}` }, `Войти через ${labels[p]}`)));
    social.hidden = social.childElementCount === 0;
  }).catch(() => {});
  const show = () => {
    const error = h('p', { class: 'error', role: 'alert' }, failed ? 'Не удалось войти через внешний сервис. Попробуйте ещё раз.' : '');
    box.replaceChildren(h('form', { class: 'form', onsubmit: e => { e.preventDefault(); error.textContent = ''; const v = Object.fromEntries(new FormData(e.currentTarget)); busy(e.submitter, async () => { await api('POST', fresh ? '/auth/register' : '/auth/login', fresh ? { ...v, token } : v); await done(); }, x => { error.textContent = x.message; }); } },
      fresh && field('Имя и фамилия', 'name', { autocomplete: 'name', maxlength: 120 }, 'Так вас увидят участники проекта'), field('Логин', 'login', { autocomplete: 'username', autocapitalize: 'none', minlength: 3, maxlength: 120, spellcheck: 'false' }),
      field('Пароль', 'password', { type: 'password', autocomplete: fresh ? 'new-password' : 'current-password', maxlength: 200, ...(fresh ? { minlength: 10 } : {}) }, fresh && 'Не короче 10 символов'), error, h('button', { class: 'btn main wide' }, fresh ? 'Создать учётную запись' : 'Войти'),
      token && h('button', { type: 'button', class: 'btn quiet', onclick: () => { fresh = !fresh; show(); } }, fresh ? 'У меня уже есть учётная запись' : 'Создать новую учётную запись')), social, privacyLink());
  };
  show(); return box;
}
async function inviteGate(token) {
  gate('Приглашение', skeleton(2));
  const leave = () => { sessionStorage.removeItem('invite'); boot(); };
  try {
    const i = await api('POST', '/invites/preview', { token }), user = await whoami();
    const accept = async () => { const r = await api('POST', '/invites/accept', { token }); sessionStorage.removeItem('invite'); history.replaceState(null, '', `#/p/${r.projectId}`); await boot(); };
    gate(`Проект «${i.projectName}»`, h('p', {}, `Вас приглашает ${i.invitedBy}. Ссылка действует до ${moment(i.expiresAt)}.`),
      user ? h('div', { class: 'form' }, h('p', {}, `Вы вошли как ${user.name}.`), h('button', { type: 'button', class: 'btn main wide', onclick: e => busy(e.currentTarget, accept) }, 'Вступить в проект'), h('button', { type: 'button', class: 'btn quiet', onclick: leave }, 'Не сейчас')) : credentials(token, accept));
  } catch (e) { gate('Приглашение не открылось', h('p', {}, e.message), h('button', { type: 'button', class: 'btn', onclick: e.code === 'NETWORK' ? () => inviteGate(token) : leave }, e.code === 'NETWORK' ? 'Повторить' : 'Перейти в «Замысел»')); }
}
async function consentGate(id) {
  gate('Подключение ассистента', skeleton(2));
  try {
    const user = await whoami();
    if (!user) return gate('Войдите, чтобы подключить ассистента', credentials(null, () => consentGate(id)));
    const c = await api('GET', `/oauth/consent?id=${encodeURIComponent(id)}`), answer = approve => e => busy(e.currentTarget, async () => { location.href = (await api('POST', '/oauth/consent', { id, approve })).redirect; });
    gate(`Подключить «${c.client}»?`, h('p', {}, `Клиент сможет читать и менять ваши проекты от имени «${user.name}», с вашими правами. Нового участника это не создаёт. Отключить его можно в настройках.`), h('p', {}, `После подтверждения вы вернётесь на ${c.returnTo}. Подтверждайте, только если вы сами начали подключение.`),
      h('div', { class: 'form' }, h('button', { type: 'button', class: 'btn main wide', onclick: answer(true) }, 'Подключить'), h('button', { type: 'button', class: 'btn wide', onclick: answer(false) }, 'Отказаться')));
  } catch (e) { gate('Не получилось подключить', h('p', {}, e.message), h('button', { type: 'button', class: 'btn', onclick: () => location.replace('/') }, 'Перейти в «Замысел»')); }
}
async function whoami() { try { return (await api('GET', '/me')).user; } catch (e) { if (e.status === 401) return null; throw e; } }

// ---------- Запуск и адреса ----------
function route(depth) {
  const m = /^#\/p\/([\w-]+)(?:\/o\/([\w-]+))?$/.exec(location.hash);
  if (!m) return;
  const [, projectId, objectId] = m;
  if (depth) { // перезагрузка: записи истории уже есть, слои встают на свои места
    if (!objectId) openProject(projectId, depth); else { if (depth > 1) openProject(projectId, depth - 1); openObject(project(projectId), objectId, depth); }
  } else { history.replaceState({ depth: 0 }, '', '#/'); openProject(projectId); if (objectId) openObject(project(projectId), objectId); }
}
async function boot() {
  const invite = /^#invite=([\w-]+)$/.exec(location.hash)?.[1], consent = new URLSearchParams(location.search).get('oauth_request');
  if (invite) { sessionStorage.setItem('invite', invite); history.replaceState(null, '', '/'); } // секрет не остаётся в адресе
  if (consent) return consentGate(consent);
  if (sessionStorage.getItem('invite')) return inviteGate(sessionStorage.getItem('invite'));
  try { me = await whoami(); } catch (e) { return gate('Нет связи', h('p', {}, e.message), h('button', { type: 'button', class: 'btn', onclick: boot }, 'Повторить')); }
  if (!me) return gate('Физтех.Замысел', h('p', {}, 'Войдите, чтобы создать свой проект. Чтобы вступить в проект команды, откройте приглашение.'), credentials(null, boot));
  root.replaceChildren(); stack.length = 0; projects.clear();
  const depth = here();
  if (!history.state) history.replaceState({ depth: 0 }, '', location.hash || '#/');
  home(); route(depth);
}
boot();
