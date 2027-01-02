import {
  api,
  appearance,
  mostPrompt,
  ApiError,
  avatar,
  busy,
  copy,
  day,
  failure,
  h,
  icon,
  iconButton,
  initials,
  isPast,
  markdown,
  moment,
  newId,
  notice,
  outLink,
  plural,
  size,
  skeleton,
  toast,
  tone,
} from '/ui.js';

import { welcome } from '/welcome.js';
import { fleet } from '/nodes.js';
import { evidence, knowledgeGraph, readAnswer } from '/knowledge.js';
const nodePanel = (p) => (p.fleet ??= fleet(p, { call, mutate, sheet, back, edit, openObject, pull, keyer }));
const mark = () => h('img', { src: '/mark.svg', alt: '', width: 30, height: 30 });

const root = document.getElementById('app');
const PLURAL = {
  node: 'Ноды',
  node_template: 'Шаблоны',
  shared_context: 'Общий контекст',
  note: 'Заметки',
  task: 'Задачи',
  file: 'Файлы',
  startup: 'Стартапы',
  expert: 'Эксперты',
  program: 'Программы',
  skill: 'Навыки',
};
const CHANNEL = { mcp: 'через ассистента', web: '', system: 'система' };
let me = null;

// ---------- Видимая область: на iOS клавиатура не меняет размеры страницы, поэтому следим за visualViewport ----------
const fit = () => {
  const v = visualViewport;
  document.documentElement.style.setProperty('--vh', `${v.height}px`);
  document.documentElement.style.setProperty('--vtop', `${v.offsetTop}px`);
};
if (window.visualViewport) {
  fit();
  visualViewport.addEventListener('resize', fit);
  visualViewport.addEventListener('scroll', fit);
}

// ---------- Слои. Каждый слой — запись в истории браузера, поэтому «Назад» закрывает верхний, а нижние не пересоздаются ----------
const stack = []; // [{ depth, el, project?, covers?, host?, onClose?, onChanges?, onEvict?, focus }]
const top = () => stack.at(-1),
  here = () => history.state?.depth ?? 0;
let settled = [];
function mount(layer, depth) {
  layer.depth = depth;
  layer.focus = document.activeElement;
  const under = layer.covers ?? top()?.host ?? top()?.el;
  if (under) {
    under.inert = true;
    layer.under = under;
  }
  stack.push(layer);
  if (layer.el && !layer.el.isConnected) root.append(layer.el);
  (layer.first ?? layer.el?.querySelector('h1, h2'))?.focus({ preventScroll: true });
  return layer;
}
function open(layer, path = location.hash, state = {}) {
  const depth = here() + 1;
  history.pushState({ ...state, depth }, '', path || '#/');
  return mount(layer, depth);
}
function drop(layer) {
  layer.onClose?.();
  if (layer.under) layer.under.inert = false;
  if (layer.el) layer.el.inert = true;
  if (layer.el) {
    if (layer.sheet) {
      const panel = layer.el.querySelector('.sheet');
      const active = motion.get(panel);
      if (active && !panel.classList.contains('copied')) morph(panel, active.source, true);
      layer.el.classList.add('leaving');
      setTimeout(() => {
        motion.get(panel)?.cancel();
        layer.el.remove();
      }, desktop.matches ? 100 : 160);
    } else layer.el.remove();
  }
  if (layer.focus?.isConnected) layer.focus.focus({ preventScroll: true });
}
const back = (n = 1) =>
  new Promise((done) => {
    settled.push(done);
    history.go(-n);
  });
addEventListener('popstate', (e) => {
  const depth = e.state?.depth;
  if (!stack.length || location.hash.startsWith('#invite=')) {
    boot();
    return;
  }
  if (depth === undefined) {
    const d = top().depth + 1;
    while (stack.length > 1) drop(stack.pop());
    history.replaceState({ depth: d }, '');
    route(d, true);
    return;
  } // адрес введён вручную
  while (stack.length > 1 && top().depth > depth) drop(stack.pop());
  // ponytail: слой, которого уже нет (после перезагрузки или «Вперёд»), не восстанавливаем, а проходим мимо.
  if (top() && top().depth !== depth) {
    history.back();
    return;
  }
  settled.splice(0).forEach((f) => f());
});
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && top()?.escape) {
    e.preventDefault();
    back();
  }
});

const screen = (...kids) => h('div', { class: 'screen' }, kids);
const heading = (text, level = 'h1') => h(level, { tabindex: '-1' }, text);
function sheet(title, body, o = {}) {
  const box = h('div', { class: 'body' }, body);
  const el = h(
    'div',
    {},
    h('div', { class: 'veil', onclick: () => back() }),
    h(
      'div',
      { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h(
        'header',
        {},
        heading(title, 'h2'),
        iconButton('close', 'Закрыть', () => back()),
      ),
      box,
    ),
  );
  const panel = el.querySelector('.sheet');
  let y;
  panel.addEventListener('pointerdown', (e) => {
    if(desktop.matches)return;
    if (e.target.closest('button, input, textarea, a, select') || panel.classList.contains('popover')) return;
    if (e.clientY - panel.getBoundingClientRect().top < 30) {
      y = e.clientY;
      panel.setPointerCapture(e.pointerId);
    }
  });
  panel.addEventListener('pointermove', (e) => {
    if (y != null) panel.style.translate = '0 ' + Math.max(0, e.clientY - y) + 'px';
  });
  panel.addEventListener('lostpointercapture', (e) => {
    if (y == null) return;
    const dy = e.clientY - y;
    y = null;
    panel.style.translate = '';
    if (dy > 65 && top()?.el === el) back();
    else fly(panel, [{ translate: '0 ' + Math.max(0, dy) + 'px' }, { translate: 'none' }]);
  });
  const layer = { el, sheet: true, escape: true, ...o };
  return Object.assign(o.depth ? mount(layer, o.depth) : open(layer, o.path), { box });
}
const confirmSheet = (title, text, action, run) => {
  const error = h('p', { class: 'error', role: 'alert' });
  sheet(title, [
    h('p', {}, text),
    error,
    h(
      'button',
      {
        type: 'button',
        class: 'btn danger wide',
        onclick: (e) =>
          busy(e.currentTarget, run, (x) => {
            error.textContent = x.message;
          }),
      },
      action,
    ),
  ]);
};

// ---------- Проект: общий контекст экрана, карточек и форм ----------
const projects = new Map();
function project(id) {
  if (!projects.has(id)) projects.set(id, { id, schemas: new Map(), members: [], manifest: null, cursor: null });
  return projects.get(id);
}
/** Любой ответ 404 перепроверяется по manifest: удалён объект или закрыт весь проект. */
async function call(p, method, path, body) {
  try {
    return await api(method, path, body);
  } catch (e) {
    if (e.status === 401) ended();
    if (e.status === 404 && projects.get(p.id) === p) {
      try {
        await api('GET', `/projects/${p.id}/manifest`);
      } catch (x) {
        if (x.status === 404) {
          evict(p);
          throw Object.assign(new Error(''), { code: 'GONE' });
        }
      }
    }
    throw e;
  }
}
const ended = () => {
  if (me) {
    me = null;
    location.reload();
  }
}; // сессия закончилась: на экране не должно остаться данных
function evict(p) {
  if (!projects.delete(p.id)) return;
  for (const k of Object.keys(sessionStorage)) if (k.startsWith(`draft:${p.id}`)) sessionStorage.removeItem(k);
  localStorage.removeItem(`view:${p.id}`);
  const first = stack.findIndex((l) => l.project === p);
  for (const l of stack) l.onEvict?.();
  if (first > 0) {
    const n = here() - stack[first].depth + 1;
    for (const l of stack.slice(first)) l.el?.replaceChildren();
    back(n);
  }
  toast('Проект больше недоступен. Его данные убраны с экрана.');
  refreshHome();
}
function load(p) {
  if (p.manifest) return p;
  return (p.loading ??= (async () => {
    try {
      const [manifest, members] = await Promise.all([
        call(p, 'GET', `/projects/${p.id}/manifest`),
        call(p, 'GET', `/projects/${p.id}/members`),
      ]);
      p.manifest = manifest;
      p.members = members.items;
      p.cursor ??= manifest.cursor;
      return p;
    } finally {
      p.loading = null;
    }
  })());
}
/** Повтор после потери ответа идёт с тем же ключом и не создаёт вторую запись. Изменённое тело получает новый ключ. */
const keyer = () => {
  let last;
  return (body) => {
    const text = JSON.stringify(body);
    if (last?.text !== text) last = { text, id: newId() };
    return last.id;
  };
};
async function schema(p, type) {
  if (!p.schemas.has(type)) p.schemas.set(type, await call(p, 'GET', `/projects/${p.id}/schema/${encodeURIComponent(type)}`));
  return p.schemas.get(type);
}
const person = (p, id) => p.members.find((m) => m.memberId === id);
const typeLabel = (p, type) => p.manifest?.types.find((t) => t.type === type)?.label ?? type;
// A lost response can be retried with the same pair of request IDs.
async function withNote(p, op, note, requestId) {
  const { results } = await call(p, 'POST', `/projects/${p.id}/mutations`, { operations: [
    { requestId: requestId + '-note', op: 'create', object: { type: 'note', ...note } },
    { requestId, ...op },
  ] });
  const failure = results.find(r => !r.ok && r.error.code !== 'BATCH_ABORTED') ?? results.find(r => !r.ok);
  if (failure) throw new ApiError(failure.status, failure.error);
  return results[1];
}

function noteInputs(values = {}) {
  const title = h('input', { class: 'input', placeholder: 'Название заметки', 'aria-label': 'Название заметки', maxlength: 300, value: values.title ?? '' });
  const body = h('textarea', { class: 'input', placeholder: 'Текст заметки', 'aria-label': 'Текст заметки', rows: 4, maxlength: 200000, value: values.body ?? '' });
  return { title, body, read: () => ({ title: title.value, body: body.value }),
    object: fallback => ({ title: title.value.trim() || fallback.slice(0,300), fields: {body: body.value} }) };
}

async function mutate(p, op, requestId = newId()) {
  const {
    results: [r],
  } = await call(p, 'POST', `/projects/${p.id}/mutations`, { operations: [{ requestId, ...op }] });
  if (!r.ok) throw new ApiError(r.status, r.error);
  return r;
}
/** Дельта с последнего курсора. Полную выборку повторяем, только если изменения есть. */
async function pull(p, people = false) {
  if (!p?.cursor) return;
  if (p.pulling) return p.pulling.then(() => pull(p, people)); // своя правка могла не попасть в уже идущий запрос
  return (p.pulling = (async () => {
    try {
      const changed = new Map();
      let more = true;
      while (more) {
        const r = await call(p, 'POST', `/projects/${p.id}/sync`, { cursor: p.cursor, limit: 100 });
        r.changes.forEach((c) => changed.set(c.objectId, c));
        p.cursor = r.nextCursor;
        more = r.hasMore;
      }
      if (people) {
        p.members = (await call(p, 'GET', `/projects/${p.id}/members`)).items;
        p.showPeople?.();
      }
      if (changed.size) await Promise.all(stack.filter((l) => l.project === p).map((l) => l.onChanges?.(changed)));
    } catch (e) {
      if (e.code === 'CURSOR_EXPIRED') {
        p.manifest = p.cursor = null;
        await load(p);
        await Promise.all(stack.filter((l) => l.project === p).map((l) => l.onChanges?.(null)));
      } else if (!['NETWORK', 'GONE'].includes(e.code)) console.error(e); // фоновая проверка: следующая попытка будет через 20 секунд
    } finally {
      p.pulling = null;
    }
  })());
}
const current = () => stack.findLast((l) => l.project)?.project;
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) pull(current(), true);
});
addEventListener('online', () => pull(current(), true));
setInterval(() => {
  if (!document.hidden) current() ? pull(current(), true) : me && refreshHome();
}, 20_000);

// ---------- Вне проекта ----------
let refreshHome = () => {};
import { art } from '/art.js';
const round = (key, label, onclick) => h('button', { type: 'button', class: 'orb', 'aria-label': label, onclick }, art(key));
const marks = ['globe', 'calendar', 'bubble', 'startup', 'skill', 'node', 'file', 'history', 'task', 'grid'];
const colors = ['#FFCC00', '#FF4D4D', '#3586FF', '#2BAE56', '#D876FF'];
const emblem = (i, c) => {
  const el = i < 3 ? art(marks[i]) : icon(marks[i]);
  el.style.color = colors[c];
  return el;
};
const ease = 'cubic-bezier(.2,.8,.18,1)';
function fly(el, frames, duration = desktop.matches ? 100 : 360) {
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) return el.animate(frames, { duration, easing: ease });
}
// Reveal a full-size sheet through a rounded opening. Keep text and icons at 1:1.
// Re-read the destination while the keyboard moves or async content replaces a skeleton.
const motion = new WeakMap();
function morph(panel, source, reverse = false) {
  if (desktop.matches || !source?.isConnected || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const origin = source.getBoundingClientRect();
  if (!origin.width || !origin.height) return;
  const previous = motion.get(panel);
  previous?.cancel();
  panel.classList.add('morph-origin');
  const radius = parseFloat(getComputedStyle(panel).borderTopLeftRadius);
  const buttonRadius = Math.min(parseFloat(getComputedStyle(source).borderTopLeftRadius) || 0, origin.height / 2);
  const bounds = (r, radius) => ({ x: r.x, y: r.y, width: r.width, height: r.height, radius });
  const from = previous?.box ?? (reverse ? bounds(panel.getBoundingClientRect(), radius) : bounds(origin, buttonRadius));
  const start = performance.now();
  let frame, dx = 0, dy = 0;
  const state = { source, box: from, cancel() {
    cancelAnimationFrame(frame);
    panel.style.removeProperty('transform');
    panel.style.removeProperty('clip-path');
    panel.style.removeProperty('--reveal');
    motion.delete(panel);
  }};
  motion.set(panel, state);
  function tick(now) {
    if (!panel.isConnected) return state.cancel();
    const r = panel.getBoundingClientRect();
    const sheet = { x: r.x - dx, y: r.y - dy, width: r.width, height: r.height, radius };
    const target = reverse ? bounds(source.getBoundingClientRect(), buttonRadius) : sheet;
    const t = Math.min(1, Math.max(0, now - start) / (reverse ? 155 : 420));
    const p = 1 - (1 - t) ** 3;
    const mix = key => from[key] * (1 - p) + target[key] * p;
    const box = state.box = { x: mix('x'), y: mix('y'), width: mix('width'), height: mix('height'), radius: mix('radius') };
    const x = (r.width - box.width) / 2, y = (r.height - box.height) / 2;
    dx = box.x - sheet.x - x;
    dy = box.y - sheet.y - y;
    panel.style.transform = `translate3d(${dx}px,${dy}px,0)`;
    panel.style.clipPath = `inset(${y}px ${x}px round ${box.radius}px)`;
    panel.style.setProperty('--reveal', String(reverse ? 1 - p : Math.max(0, (t - 0.23) / 0.77)));
    if (t < 1) frame = requestAnimationFrame(tick);
    else if (!reverse) {
      state.cancel();
      motion.set(panel, { source, cancel: () => motion.delete(panel) });
    }
  }
  tick(start);
  return state;
}
let install;
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  install = e;
});
addEventListener('appinstalled', () => {
  install = null;
  toast('Приложение установлено');
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
function settings(event) {
  const body = h('div'),
    source = event?.currentTarget ?? document.activeElement,
    layer = sheet('Настройки', body);
  if (source?.classList.contains('orb')) morph(layer.el.querySelector('.sheet'), source);
  showSettings(body);
}
const desktop = matchMedia('(min-width: 960px)');
function desktopFrame(el,id) {
  const jump = target => {
    if (target === id || top()?.el !== el) return;
    if (!id) return openProject(target);
    // Replace the room in the same history slot without exposing the hub.
    const pos = projectsList.scrollTop;
    const previous = stack.pop();
    history.replaceState({ depth: previous.depth }, '', '#/p/' + target);
    previous.switching = true;
    drop(previous);
    openProject(target, previous.depth, false, pos);
  };
  const button = (label, glyph, action) => h('button',{onclick:action,title:label},art(glyph),label);
  const projectsList = h('nav',{class:'projectList','aria-label':'Проекты'});
  const rail = h('aside',{class:'rail'},projectsList,
    button('Новый проект','plus',e=>newProject(e.currentTarget)),
    h('div',{class:'utilities'},button('Уведомления','inbox',e=>readInbox(e.currentTarget)),button('Настройки','settings',settings)));
  const find = h('button',{class:'globalFind',onclick:e=>desktopSearch(null,e.currentTarget)},art('search'),'Поиск вообще по всему',h('kbd',{},/Mac/.test(navigator.platform)?'⌘ K':'Ctrl + K'));
  el.append(rail,find);
  el.drawRail = () => {
    const pos = projectsList.scrollTop;
    projectsList.replaceChildren(...catalog.map((p,j)=>{
      const [i,c] = /^\d[0-4]$/.test(p.icon)?[...p.icon].map(Number):[j%3,[0,3,2][j%3]];
      return h('button',{title:p.id===id?'Меню проекта · '+p.name:p.name,'aria-current':p.id===id&&'page',onclick:()=>p.id===id?el.querySelector('.cap button:last-child').click():jump(p.id)},
        h('span',{class:p.unread?'flag':''},emblem(i,c)),h('span',{},p.name));
    }));
    projectsList.scrollTop=pos;
    projectsList.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'});
  };
  el.drawRail();
}
function desktopSearch(scope,source){
  const out=h('div',{class:'found'});
  const input=h('input',{type:'search',placeholder:scope?'Поиск в проекте':'Поиск вообще по всему','aria-label':'Запрос'});
  const form=h('div',{class:'desktopQuery'},art('search'),input,iconButton('close','Очистить поиск',()=>back()));
  const s=searcher(out,input,scope,{request:q=>scope?call(scope,'POST','/query',q):api('POST','/query',q)});
  const layer=sheet('Поиск',[form,out],{first:input,onClose:s.stop});
  const panel=layer.el.querySelector('.sheet');
  panel.classList.add('palette');
  panel.querySelector('header').hidden=true;
  const key='recent:'+me.id+':'+(scope?.id||'all');
  const recent=()=>JSON.parse(sessionStorage.getItem(key)||'[]');
  function suggestions(){
    s.stop();
    out.replaceChildren(...recent().map(q=>h('button',{class:'row',onclick:()=>{input.value=q;s.run();input.focus()}},icon('history'),q)));
  }
  suggestions();
  input.oninput=()=>input.value.trim()?s.later():suggestions();
  panel.addEventListener('keydown',e=>{
    const rows=[...out.querySelectorAll('.row')];
    if(!rows.length)return;
    const i=rows.indexOf(document.activeElement);
    if(e.key==='Enter'&&i<0){e.preventDefault();rows[0].click()}
    if(['ArrowDown','ArrowUp'].includes(e.key)){
      e.preventDefault();
      const j=i+(e.key==='ArrowDown'?1:-1);
      (rows[j]||input).focus();
    }
  });
  const remember=()=>{const q=input.value.trim();if(q)sessionStorage.setItem(key,JSON.stringify([q,...recent().filter(v=>v!==q)].slice(0,8)))};
  out.addEventListener('click',remember,true);
  layer.onClose=()=>{remember();s.stop()};
  if(source)morph(panel,source);
}
addEventListener('keydown',e=>{
  if(!desktop.matches||e.defaultPrevented||e.isComposing||e.altKey||e.repeat)return;
  const layer=top(), el=layer?.el;
  if(!el)return;
  if(e.key==='Escape'&&el.querySelector('.card')){e.preventDefault();back();return}
  if(layer.sheet&&e.key==='Tab'){
    const items=[...el.querySelectorAll('button:not(:disabled),a,input,textarea,select')].filter(n=>n.getClientRects().length);
    if(items.length&&(!items.includes(e.target)||e.target===(e.shiftKey?items[0]:items.at(-1)))){
      e.preventDefault();(e.shiftKey?items.at(-1):items[0]).focus();
    }
    return;
  }
  if(!el.matches('.room,.hub')||e.target.closest('input,textarea,select,[contenteditable=true]'))return;
  const click=q=>el.querySelector(q)?.click();
  if(e.ctrlKey||e.metaKey){
    if(e.code==='KeyK'||e.code==='KeyF'){
      e.preventDefault();desktopSearch(e.code==='KeyF'?layer.project:null,el.querySelector('.globalFind'));
    }
    return;
  }
  if(e.key==='?')sheet('Горячие клавиши',[
    ['Ctrl / ⌘ K','Поиск по всем проектам'],['Ctrl / ⌘ F','Поиск в проекте'],['N','Новый проект'],['C','Создать задачу'],['1 · 2 · 3','Люди · Задачи · Вики'],['I','Уведомления'],['Esc','Закрыть окно']
  ].map(([k,v])=>h('div',{class:'row'},v,h('kbd',{},k))));
  else if(e.code==='KeyN')click('.rail>button');
  else if(e.code==='KeyI')click('.utilities button');
  else if(e.code==='Slash')click('.globalFind');
  else if(layer.project&&e.code==='KeyC')edit(layer.project,'task');
  else if(/^Digit[123]$/.test(e.code))click('.segments button:nth-child('+e.code.slice(-1)+')');
  else return;
  e.preventDefault();
});

function home() {
  const body = h('div', { class: 'gallery' }),
    inbox = round('inbox', 'Входящие', () => readInbox(inbox));
  const add = h('button', { class: 'new', onclick: (e) => newProject(e.currentTarget) }, art('plus'), 'Новый проект');
  const el = screen(
    h('header', { class: 'cap' }, inbox, round('settings', 'Настройки', settings)),
    h('main', { class: 'scroll' }, body),
    dock(add),
  );
  el.classList.add('hub'); desktopFrame(el);
  mount({ el }, 0);
  refreshHome = () => showProjects(body, inbox);
  refreshHome();
}
let catalog = [],
  generation = 0;
async function showProjects(body, inbox) {
  const gen = ++generation;
  if (!body.children.length) body.append(skeleton(2, 'tile-grid'));
  try {
    const items = [];
    let cursor;
    do {
      const r = await api('GET', '/projects?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
      items.push(...r.items);
      cursor = r.nextCursor;
    } while (cursor);
    if (gen !== generation) return;
    catalog = items;
    root.querySelectorAll('.hub,.room').forEach(el=>el.drawRail?.());
    const n = items.reduce((n, p) => n + p.unread, 0);
    if (n !== Number(inbox.dataset.count)) {
      inbox.dataset.count = n;
      inbox.classList.toggle('unread', !!n);
      inbox.replaceChildren(art('inbox'), h('span', {}, plural(n, 'новое уведомление', 'новых уведомления', 'новых уведомлений')));
      inbox.classList.toggle('expanded', !!n);
      setTimeout(() => inbox.classList.remove('expanded'), 2350);
    }
    if (!items.length) {
      body.replaceChildren(
        h(
          'div',
          { class: 'zero' },
          h('div', {}, h('i'), h('i'), h('i'), art('plus')),
          h('strong', {}, 'Здесь пока нет проектов'),
          h('span', {}, 'Пожалуй, это повод создать первый'),
        ),
      );
      return;
    }
    body.replaceChildren(
      h(
        'div',
        { class: 'mosaic' },
        h('span', { class: 'projectPrompt' }, 'Выберите проект'),
        items.map((p, index) => {
          const [i, c] = /^\d[0-4]$/.test(p.icon) ? [...p.icon].map(Number) : [index % 3, [0, 3, 2][index % 3]];
          return h(
            'a',
            { class: 'tile', href: '#/p/' + p.id, onclick: go(() => openProject(p.id)), title: p.name },
            h(
              'div',
              { class: 'stats' + (p.tasks > 99 || p.people > 99 ? ' crowded' : '') },
              emblem(i, c),
              h('span', { title: 'Задачи' }, art('count'), p.tasks > 999 ? '999+' : p.tasks),
              h('span', { title: 'Участники' }, art('person'), p.people > 999 ? '999+' : p.people),
            ),
            h('div', { class: 'tileName' }, p.name),
          );
        }),
        h('button', { class: 'addTile', 'aria-label': 'Добавить проект', onclick: (e) => newProject(e.currentTarget) }, art('add')),
      ),
    );
  } catch (e) {
    if (e.status === 401) return ended();
    body.replaceChildren(failure(e, refreshHome));
  }
}
async function readInbox(trigger) {
  const layer = sheet('Входящие', skeleton());
  morph(layer.el.querySelector('.sheet'), trigger);
  try {
    const groups = await Promise.all(
      catalog.map(async (p) => {
        const r = await api('GET', '/projects/' + p.id + '/activity?limit=30');
        return r.items.map((e) => ({ p, e }));
      }),
    );
    if (!stack.includes(layer)) return;
    const rows = groups.flat().sort((a, b) => Date.parse(b.e.at) - Date.parse(a.e.at));
    layer.box.replaceChildren(
      rows.length
        ? h(
            'ul',
            { class: 'list' },
            rows.map(({ p, e }) =>
              h(
                'li',
                {},
                h(
                  'button',
                  {
                    class: 'row',
                    onclick: () => (e.object && !e.object.deleted ? openObject(project(p.id), e.object.id) : openProject(p.id)),
                  },
                  h(
                    'div',
                    {},
                    h('strong', {}, p.name),
                    h('p', {}, e.actor.displayName + ' · ' + e.summary),
                    h('span', { class: 'meta' }, moment(e.at)),
                  ),
                ),
              ),
            ),
          )
        : notice('Пока нет уведомлений'),
    );
    await Promise.all(catalog.filter((p) => p.unread).map((p) => api('POST', '/projects/' + p.id + '/seen', { seq: p.seq })));
    refreshHome();
  } catch (e) {
    layer.box.replaceChildren(failure(e, () => back()));
  }
}
function compact(title, content, trigger, close) {
  const layer = sheet(title, content, { onClose: close });
  const panel = layer.el.querySelector('.sheet');
  panel.classList.add('compact');
  panel.querySelector('header').hidden = true;
  if (trigger) morph(panel, trigger);
  return layer;
}
function newProject(trigger, p) {
  const m = p?.manifest,
    key = keyer();
  let [i, c] = /^\d[0-4]$/.test(m?.icon) ? [...m.icon].map(Number) : [0, 0];
  const name = h('input', {
    name: 'name',
    value: m?.name || '',
    placeholder: 'Как назовём проект?',
    maxlength: 120,
    autocomplete: 'off',
  });
  const desc = h('textarea', {
    name: 'description',
    value: m?.description || '',
    placeholder: 'Кратко опиши его суть',
    maxlength: 2000,
  });
  const fields = h('div', { class: 'fields' }, name, desc),
    choices = h('div', { class: 'choicesGrid', hidden: true });
  const toggle = h('button', {
    type: 'button',
    class: 'picker',
    'aria-label': 'Выбор иконки',
    onclick: () => {
      choices.hidden = !choices.hidden;
      fields.hidden = !choices.hidden;
      fly(choices.hidden ? fields : choices, [
        { opacity: 0, transform: desktop.matches ? 'none' : 'scale(.88)' },
        { opacity: 1, transform: 'none' },
      ]);
    },
  });
  function paint() {
    toggle.replaceChildren(emblem(i, c), art('pen'));
    choices.replaceChildren(
      ...colors.map((color, n) => {
        const dot = h('i');
        dot.style.background = color;
        return h(
          'button',
          {
            type: 'button',
            'aria-label': ['Жёлтый', 'Красный', 'Синий', 'Зелёный', 'Фиолетовый'][n],
            'aria-pressed': String(c === n),
            onclick: () => {
              c = n;
              paint();
            },
          },
          dot,
        );
      }),
      ...marks.map((mark, n) =>
        h(
          'button',
          {
            type: 'button',
            'aria-label': mark,
            'aria-pressed': String(i === n),
            onclick: () => {
              i = n;
              paint();
              toggle.click();
            },
          },
          emblem(n, c),
        ),
      ),
    );
  }
  paint();
  const submit = h('button', { class: 'action' }, p ? 'Сохранить' : 'Создать проект');
  const form = h(
    'form',
    {
      class: 'composer',
      onsubmit: (e) => {
        e.preventDefault();
        busy(submit, async () => {
          const data = { name: name.value.trim() || 'Новый проект', description: desc.value.trim(), icon: String(i) + c };
          if (p) {
            await call(p, 'PUT', '/projects/' + p.id + '/appearance', data);
            Object.assign(m, data);
            p.rename(data.name);
            if (top() === layer) await back();
            refreshHome();
            return;
          }
          const r = await api('POST', '/projects', { ...data, preset: 'osp', requestId: key(data) });
          refreshHome();
          if (top() !== layer) return;
          const panel = layer.el.querySelector('.sheet');
          if (!desktop.matches) {
            // Replace the composer history entry with the project, retaining its sheet above it.
            stack.pop();
            history.replaceState({ depth: layer.depth }, '', '#/p/' + r.id);
            openProject(r.id, layer.depth, { layer, submit });
            return;
          }
          panel.classList.add('created');
          layer.el.classList.add('handoff');
          await back();
          openProject(r.id, undefined, true);
        });
      },
    },
    fields,
    choices,
    toggle,
    submit,
  );
  if (!p) submit.classList.add('flowAction');
  const layer = compact(p ? 'Изменить проект' : 'Новый проект', form, trigger);
}
/** Обычный тап открывает слой, а Ctrl/⌘ и средняя кнопка — новую вкладку. */
const go = (run) => (e) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  run();
};
async function showSettings(body) {
  body.replaceChildren(skeleton(3));
  try {
    const { user, mcpUrl, connections } = await api('GET', '/me');
    const command = (label, text) =>
      h(
        'div',
        {},
        h('small', { class: 'meta' }, label),
        h(
          'div',
          { class: 'command' },
          h('code', {}, text),
          iconButton('copy', `Скопировать: ${label}`, async () =>
            toast((await copy(text)) ? 'Скопировано' : 'Выделите текст и скопируйте вручную'),
          ),
        ),
      );
    const site = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
    body.replaceChildren(
      h(
        'div',
        { class: 'settings' },
        h('section', {class:'theme-line'}, h('h2', {}, 'Оформление'), appearance()),
        h('section', {}, h('h2', {}, 'Аккаунт'), h('div', {}, h('strong', {}, user.name), h('p', {}, isGuest(user) ? 'Гостевой доступ действует в этом браузере до завершения сессии.' : user.login))),
        h(
          'section',
          {},
          h('h2', {}, 'Подключить своего ассистента'),
          h(
            'p',
            {},
            'Добавьте адрес в клиент с поддержкой MCP. Откроется эта страница, и вы подтвердите доступ. Ассистент действует от вашего имени и видит только ваши проекты.',
          ),
          command('Адрес сервера', mcpUrl),
          command('Claude Code', `claude mcp add --transport http zamysel ${mcpUrl}`),
          command('Codex', `codex mcp add zamysel --url ${mcpUrl}`),
          h('p', {}, 'Claude в браузере: ', site('https://claude.ai/customize/connectors', 'Коннекторы'), ' → Add custom connector → вставьте адрес сервера.'),
          h('p', {}, 'ChatGPT: ', site('https://chatgpt.com/plugins', 'Плагины'), ' → плюс → Add custom MCP server → вставьте адрес, вход OAuth. В новом чате выберите подключение через @.'),
          h('p', {}, 'Пригласили в проект? Пришлите ссылку-приглашение своему ассистенту: он покажет, кто зовёт, и вступит с вашего согласия.'),
        ),
        h(
          'section',
          {},
          h('h2', {}, 'Подключённые клиенты'),
          connections.length
            ? h(
                'ul',
                { class: 'list' },
                connections.map((c) =>
                  h(
                    'li',
                    {},
                    h(
                      'div',
                      { class: 'row' },
                      h(
                        'div',
                        {},
                        h('strong', {}, c.name),
                        h(
                          'span',
                          { class: 'meta' },
                          c.lastUsedAt ? `Последнее обращение: ${moment(c.lastUsedAt)}` : `Подключён ${moment(c.createdAt)}`,
                        ),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          class: 'btn quiet',
                          'aria-label': `Отключить ${c.name}`,
                          onclick: () =>
                            confirmSheet(
                              `Отключить «${c.name}»?`,
                              'Клиент сразу потеряет доступ к проектам. Подключить его снова можно в любой момент.',
                              'Отключить',
                              async () => {
                                await api('DELETE', `/me/connections/${c.id}`);
                                await back();
                                showSettings(body);
                              },
                            ),
                        },
                        'Отключить',
                      ),
                    ),
                  ),
                ),
              )
            : h('p', {}, 'Пока ни одного.'),
        ),
        h(
          'section',
          {},
          !matchMedia('(display-mode: standalone)').matches &&
            h(
              'button',
              {
                class: 'btn',
                onclick: async () => {
                  if (!install) return toast('В Chrome откройте меню ⋮ и выберите «Добавить на главный экран»');
                  await install.prompt();
                  install = null;
                },
              },
              'Установить приложение',
            ),
          privacyLink(),
          h(
            'button',
            {
              type: 'button',
              class: 'btn',
              onclick: (e) =>
                busy(e.currentTarget, async () => {
                  if (isGuest(user) && !confirm('После выхода вернуться в этот гостевой профиль не получится. Выйти?')) return;
                  await api('POST', '/auth/logout');
                  sessionStorage.clear();
                  localStorage.clear();
                  me = null;
                  location.replace('/?login=1');
                }),
            },
            'Выйти',
          ),
        ),
      ),
    );
  } catch (e) {
    if (e.status === 401) return ended();
    body.replaceChildren(failure(e, () => showSettings(body)));
  }
}

// ---------- Поиск ----------
function searcher(out, input, scope, show) {
  let turn = 0,
    timer;
  const run = async () => {
    const text = input.value.trim(),
      mine = ++turn;
    if (!text) {
      out.replaceChildren();
      return;
    }
    if (!out.querySelector('.list')) out.replaceChildren(h('div', { class: 'column' }, skeleton(4)));
    try {
      const r = await show.request({ mode: 'search', text, limit: 10, ...(scope ? { projectId: scope.id } : {}) });
      if (mine !== turn) return; // пришёл ответ на прошлый запрос
      const hint = r.degraded
        ? 'Поиск по смыслу сейчас недоступен. Показаны совпадения по словам.'
        : r.weak
          ? 'Точного ответа, похоже, нет. Вот самое близкое.'
          : r.indexing
            ? 'Недавние изменения ещё обрабатываются, часть результатов может появиться позже.'
            : '';
      out.replaceChildren(
        h(
          'div',
          { class: 'column' },
          hint && h('p', { class: 'hint' }, hint),
          h('p', { class: 'sr', role: 'status' }, `Результатов: ${r.items.length}`),
          r.items.length
            ? h(
                'ul',
                { class: 'list' },
                r.items.map((i) =>
                  h(
                    'li',
                    {},
                    h(
                      'a',
                      {
                        class: 'row',
                        href: `#/p/${i.projectId}/o/${i.id}`,
                        onclick: go(() => openObject(project(i.projectId), i.id)),
                      },
                      icon(i.type),
                      h(
                        'div',
                        {},
                        h('strong', {}, i.title),
                        h('p', {}, i.snippet),
                        h(
                          'span',
                          { class: 'meta' },
                          [
                            !scope && i.projectName,
                            scope ? typeLabel(scope, i.type) : (PLURAL_ONE[i.type] ?? i.type),
                            i.source.page && `стр. ${i.source.page}`,
                            i.source.checkedAt && `проверено ${day(i.source.checkedAt)}`,
                          ]
                            .filter(Boolean)
                            .join(' · '),
                        ),
                      ),
                    ),
                  ),
                ),
              )
            : notice('Ничего не нашлось', 'Попробуйте описать иначе: поиск понимает смысл, а не только точные слова.'),
        ),
      );
      out.scrollTop = 0;
    } catch (e) {
      if (mine === turn && e.code !== 'GONE') {
        if (e.status === 401) return ended();
        out.replaceChildren(failure(e, run));
      }
    }
  };
  return {
    run,
    later: () => {
      clearTimeout(timer);
      timer = setTimeout(run, 300);
    },
    stop: () => {
      turn++;
      clearTimeout(timer);
      out.replaceChildren();
    },
  };
}
const PLURAL_ONE = {
  node: 'Нода',
  node_template: 'Шаблон',
  shared_context: 'Общий контекст',
  note: 'Заметка',
  task: 'Задача',
  file: 'Файл',
  startup: 'Стартап',
  expert: 'Эксперт',
  program: 'Программа',
  skill: 'Навык',
};
function dock(main, p) {
  const bar = h(
    'footer',
    { class: 'dock' },
    main,
    round('search', p ? 'Поиск в проекте' : 'Поиск по всем проектам', () => {
      if(desktop.matches)return desktopSearch(p,bar.querySelector('.orb'));
      const input = h('input', {
          type: 'search',
          maxlength: 1000,
          enterkeyhint: 'search',
          placeholder: p ? 'Поиск по проекту' : 'Поиск вообще по всему',
          'aria-label': 'Запрос',
        }),
        out = h('main', { class: 'found scroll' });
      const host = bar.parentNode,
        base = bar.previousSibling;
      const key = 'recent:' + me.id + ':' + (p?.id || 'all');
      const remember = (text) =>
        sessionStorage.setItem(key, JSON.stringify([text, ...recent().filter((x) => x !== text)].slice(0, 8)));
      const recent = () => JSON.parse(sessionStorage.getItem(key) || '[]');
      const s = searcher(out, input, p, {
        request: async (q) => {
          const r = await (p ? call(p, 'POST', '/query', q) : api('POST', '/query', q));
          if (out.isConnected && input.value.trim() === q.text) remember(q.text);
          return r;
        },
      });
      function historyList() {
        s.stop();
        out.replaceChildren(
          h(
            'div',
            { class: 'column' },
            recent().map((text) =>
              h(
                'button',
                {
                  class: 'row',
                  onclick: () => {
                    input.value = text;
                    s.run();
                  },
                },
                icon('history'),
                h('span', {}, text),
              ),
            ),
          ),
        );
      }
      input.oninput = () => (input.value.trim() ? s.later() : historyList());
      const form = h(
        'form',
        {
          class: 'finder',
          role: 'search',
          onsubmit: (e) => {
            e.preventDefault();
            if (input.value.trim()) s.run();
            input.blur();
          },
        },
        art('search'),
        input,
        iconButton('close', 'Очистить поиск', () => back()),
      );
      base.after(out);
      main.inert = true;
      bar.querySelector('.orb').inert = true;
      bar.querySelector('.finder.closing')?.remove();
      bar.append(form);
      // Establish the collapsed width before starting the reversible transition.
      form.getBoundingClientRect();
      bar.classList.add('searching');
      historyList();
      open({
        covers: base,
        host,
        first: input,
        escape: true,
        onEvict: () => {
          s.stop();
          out.replaceChildren();
        },
        onClose: () => {
          main.inert = false;
          bar.querySelector('.orb').inert = false;
          s.stop();
          out.remove();
          bar.classList.remove('searching');
          form.inert = true;
          form.classList.add('closing');
          setTimeout(() => form.remove(), 260);
        },
      });
    }),
  );
  return bar;
}
function openProject(id, depth, onboard = false, railPosition = null, section) {
  const switching = railPosition !== null;
  const p = project(id);
  let body = h("div");
  const scroll = h("main", { class: "scroll middle" }, body);
  const title = heading(''),
    tabs = h('nav', { class: 'segments', 'aria-label': 'Разделы проекта' });
  const menu = round('dots', 'Меню проекта', actions);
  menu.disabled = true;
  const el = screen(
    h(
      'header',
      { class: 'cap' },
      round('back', 'К проектам', () => back(top()?.host === el ? 2 : 1)),
      title,
      menu,
    ),
    scroll,
    dock(tabs, p),
  );
  el.classList.add('room'); desktopFrame(el,id);
  p.rename = (name) => {
    title.textContent = name;
    document.title = name;
  };
  let view,
    state = [];
  const people = { id: 'people', title: 'Люди', types: [] };
  const memory = { id: 'memory', title: 'Память проекта', types: ['shared_context', 'node'] };
  const chat = () => location.assign('/infobot.html');
  function actions() {
    if (!view) return;
    const layer = sheet('Меню проекта', []);
    const panel = layer.el.querySelector('.sheet');
    panel.classList.add('popover');
    const option = (key, label, fn) =>
      h(
        'button',
        {
          class: 'row',
          'aria-label': label,
          onclick: async () => {
            await back();
            fn();
          },
        },
        icon(key),
        label,
      );
    const owner = p.manifest.role === 'owner';
    panel.replaceChildren(
      ...[
        p.manifest.infobotNodeId && option('node', 'Чат с Инфоботом', chat),
        option('history', 'История проекта', () => activity(p)),
        option('copy', 'Скопировать запрос для ассистента', async () => {
          let prompt;
          try { prompt = await mostPrompt(p.id); } catch (e) { toast(e.message); return; }
          if (await copy(prompt)) toast('Вставьте запрос в чат с ассистентом');
          else window.prompt('Скопируйте запрос', prompt);
        }),
        option('node', 'Подключить ассистента', () => location.assign('/most/'+p.id+'#access')),
        owner && option('edit', 'Изменить проект', () => newProject(menu, p)),
        owner && option('copy', 'Пригласить по ссылке', () => inviteSheet(p)),
        owner &&
          option('close', 'Отозвать общие ссылки', () =>
            confirmSheet('Отозвать ссылки?', 'Все общие ссылки этого проекта перестанут работать.', 'Отозвать', async () => {
              await call(p, 'POST', '/projects/' + id + '/revoke-shared');
              await back();
              toast('Ссылки отозваны');
            }),
          ),
        !desktop.matches && option('settings', 'Настройки', settings),
      ].filter(Boolean),
    );
    morph(panel, desktop.matches ? el.querySelector('.rail [aria-current]') : menu);
  }
  p.showPeople = () => {
    if (view !== people) return;
    body.replaceChildren(
      h(
        'div',
        { class: 'column roster' },
        h('h2', {class:'sectionTitle'}, 'Люди', h('small',{},p.members.length)),
        p.manifest.description && h('p', { class: 'hint' }, p.manifest.description),
        h(
          'ul',
          { class: 'list' },
          p.members.map((m) =>
            h(
              'li',
              {},
              h(
                'button',
                { class: 'row', 'aria-label': m.displayName, onclick: () => memberSheet(p, m) },
                avatar(m),
                h(
                  'div',
                  {},
                  h('strong', {}, m.displayName),
                  h(
                    'span',
                    { class: 'meta' },
                    (m.role === 'owner' ? 'Владелец' : 'Участник') + (m.memberId === p.manifest.selfMemberId ? ' · Вы' : ''),
                  ),
                ),
              ),
            ),
          ),
        ),
        p.manifest.permissions.includes('invite') &&
          h(
            'button',
            { class: 'row', 'aria-label': 'Пригласить участника', onclick: (e) => inviteSheet(p, e.currentTarget) },
            icon('plus'),
            'Пригласить участника',
          ),
        h('button', { class: 'row', onclick: settings }, icon('node'), 'Подключить ассистента'),
        p.manifest.views.some(v => v.id === 'nodes') && h('button', { class: 'row', onclick: () => {
          history.replaceState(history.state, '', '#/p/' + id + '/nodes');
          choose(p.manifest.views.find(v => v.id === 'nodes'));
        } }, icon('graph'), 'Ноды проекта'),
      ),
    );
  };
  function choose(v) {
    if (!v) return;
    p.fleet?.cancel();
    const options = [people, ...['tasks', 'wiki'].map((key) => p.manifest.views.find((t) => t.id === key))];
    const idx = options.findIndex((t) => t.id === v.id);
    tabs.style.setProperty('--idx', Math.max(0, idx));
    tabs.classList.toggle('outside', idx < 0);
    tabs.replaceChildren(
      ...options.map((t) =>
        h('button', { 'aria-label': t.title, 'aria-current': t.id === v.id && 'page', onclick: () => choose(t) }, art(t.id)),
      ),
    );
    const animateTab = !switching || !!view;
    // Прямые ссылки не заменяют последнюю вкладку обычного проекта.
    if (idx >= 0) {
      if (view === memory || view?.id === 'nodes') history.replaceState(history.state, '', '#/p/' + id);
      localStorage.setItem('view:' + id, v.id);
    }
    view = v;
    state = [];
    scroll.scrollTop = 0;
    body = h("div");
    scroll.replaceChildren(body);
    if (animateTab) fly(body, [
      { opacity: 0, transform: desktop.matches ? 'none' : 'translateY(10px)' },
      { opacity: 1, transform: 'none' },
    ]);
    body.replaceChildren(h('div', { class: 'column' }, skeleton()));
    show();
  }
  const parts = async () => [{}];
  const fetchPart = (part, limit, cursor) =>
    call(p, 'POST', '/query', {
      mode: 'list',
      projectId: id,
      limit,
      ...(view.id === 'wiki' || view === memory ? { filters: { types: view.types } } : { view: view.id }),
      ...(cursor ? { cursor } : {}),
    });
  async function show() {
    const asked = view;
    if (asked === people) return p.showPeople();
    if (asked.id === 'nodes') return nodePanel(p).render(body);
    try {
      const next = await Promise.all(
        (await parts()).map(async (part, i) => ({
          ...part,
          ...(await fetchPart(part, Math.min(100, Math.max(20, state[i]?.items.length ?? 0)))),
        })),
      );
      if (asked !== view) return; // представление уже сменили
      state = next;
      paint();
    } catch (e) {
      if (asked === view && e.code !== 'GONE')
        body.replaceChildren(
          h(
            'div',
            { class: 'column' },
            failure(e, () => {
              body.replaceChildren(h('div', { class: 'column' }, skeleton()));
              show();
            }),
          ),
        );
    }
  }
  const more = (part) =>
    part.nextCursor &&
    h(
      'div',
      { class: 'more' },
      h(
        'button',
        {
          type: 'button',
          class: 'btn',
          onclick: (e) =>
            busy(e.currentTarget, async () => {
              const asked = view,
                r = await fetchPart(part, 20, part.nextCursor);
              if (asked === view && state.includes(part)) {
                part.items.push(...r.items);
                part.nextCursor = r.nextCursor;
                paint();
              }
            }),
        },
        'Показать ещё',
      ),
    );
  function paint() {
    const focused = document.activeElement?.getAttribute?.('href');
    const total = state.reduce((n, s) => n + s.items.length, 0),
      partial = state.some((s) => s.nextCursor),
      create = view === memory ? ['shared_context'] : view.types.filter((t) => t !== 'skill');
    const bar = h(
      'div',
      { class: 'toolbar' },
      h('h2', {class:'sectionTitle'}, view.title, h('small',{},String(total)+(partial?'+':''))),
      h(
        'button',
        {
          type: 'button',
          class: 'btn quiet',
          onclick: () => (create.length > 1 ? chooseType(p, create) : create[0] === 'file' ? upload(p) : edit(p, create[0])),
        },
        'Добавить',
      ),
    );
    const rows = state[0].items;
    const list = (items) =>
      h(
        'ul',
        { class: 'list' },
        items.map((o) => row(p, o)),
      );
    const groups =
      view.id === 'tasks'
        ? Object.entries(STATUS).map(([key, label]) => {
            const items = rows.filter((o) => (o.fields.status || 'todo') === key);
            return items.length ? h('section', { 'aria-label': label }, h('h2', {}, label), list(items)) : null;
          })
        : list(rows);
    body.replaceChildren(
      h(
        'div',
        { class: 'column records' },
        bar,
        total ? groups : notice('Здесь пока пусто', view === memory ? 'Добавьте запись в общий контекст' : view.id === 'wiki' ? 'Добавьте заметку или файл' : 'Добавьте первую задачу'),
        more(state[0]),
      ),
    );
    if (focused) body.querySelector(`[href="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }
  async function start() {
    body.replaceChildren(h('div', { class: 'column' }, skeleton()));
    try {
      await load(p);
      if (!stack.includes(layer)) return;
      menu.disabled = false;
      p.rename(p.manifest.name);
      const views = p.manifest.views,
        wiki = views.find((v) => v.id === 'wiki');
      wiki.types = [...new Set(views.filter((v) => ['wiki', 'startups', 'experts'].includes(v.id)).flatMap((v) => v.types))];
      const saved = localStorage.getItem('view:' + id);
      const direct = section === 'memory' ? memory : section === 'nodes' && views.find(v => v.id === 'nodes');
      choose(direct || (['wiki', 'tasks'].includes(saved) ? views.find((v) => v.id === saved) : people));
    } catch (e) {
      if (e.code !== 'GONE') body.replaceChildren(h('div', { class: 'column' }, failure(e, start)));
    }
  }
  const layer = {
    el,
    project: p,
    onChanges: (changed) => {
      if (view && (view.id === 'nodes' || !changed || [...changed.values()].some((c) => view.types.includes(c.type)))) return show();
    },
    onClose: () => {
      p.fleet?.cancel();
      if (!layer.switching) refreshHome();
      document.title = 'Физтех.Замысел';
    },
  };
  if (depth) mount(layer, depth);
  else open(layer, `#/p/${id}` + (section ? '/' + section : ''));
  if (switching) {
    el.querySelector('.projectList').scrollTop = railPosition;
    for (const part of el.querySelectorAll(':scope > .dock, :scope > .middle, .cap h1, .cap .orb:last-child svg')) {
      part.style.animation = 'none';
    }
  } else if (onboard) {
    el.classList.add('onboarding');
    menu.replaceChildren(art('settings'));
    inviteSheet(p, undefined, onboard === true ? null : onboard);
  } else if (!desktop.matches)
    fly(el, [
      { opacity: 0, transform: 'scale(.96)' },
      { opacity: 1, transform: 'none' },
    ]);
  start();
  if (p.cursor) pull(p, true);
}
function about(p, o) {
  const f = o.fields;
  if(o.type === 'shared_context') return f.body || 'Нет текста';
  if(o.type === 'node') return f.memory?.replace(/· [a-f0-9]{64}$/, '') || 'Нет записей в памяти';
  if (o.type === 'task')
    return f.dueDate ? `${isPast(f.dueDate) && f.status !== 'done' ? 'Срок прошёл' : 'Срок'} ${day(f.dueDate)}` : 'Без срока';
  if (o.type === 'program')
    return f.deadline ? `${isPast(f.deadline) ? 'Приём завершён' : 'Приём заявок до'} ${day(f.deadline)}` : 'Срок приёма неизвестен';
  if (o.type === 'file')
    return [f.mime === 'application/pdf' ? 'PDF' : 'Текст', f.size && size(f.size), f.description].filter(Boolean).join(' · ');
  if (o.type === 'startup') return [f.stage, f.request].filter(Boolean).join(' · ');
  if (o.type === 'note') return String(f.body || '').replace(/[#*_]/g,'').trim().slice(0,160);
  return f.competencies ?? f.summary ?? '';
}
function row(p, o) {
  const who = o.type === 'task' && o.fields.assigneeId,
    m = who && person(p, who),
    status = o.type === 'task' ? o.fields.status : null;
  return h(
    'li',
    {},
    h(
      'a',
      { class: `row${status === 'done' ? ' is-done' : ''}`, href: `#/p/${p.id}/o/${o.id}`, onclick: go(() => openObject(p, o.id)) },
      icon(status ?? o.type),
      h(
        'div',
        {},
        h('strong', {}, o.title),
        about(p, o) && h('p', {}, about(p, o)),
        h(
          'span',
          { class: 'sr' },
          [status ? STATUS[status] : typeLabel(p, o.type), m && `исполнитель ${m.displayName}`].filter(Boolean).join(', '),
        ),
      ),
      m && avatar(m, true),
    ),
  );
}
const STATUS = { todo: 'К работе', doing: 'В работе', blocked: 'Есть препятствие', done: 'Готово' };

function memberSheet(p, m) {
  const mine = m.memberId === p.manifest.selfMemberId,
    canRemove = p.manifest.permissions.includes('manage_members') && !mine;
  sheet(m.displayName, [
    h('p', {}, `${m.role === 'owner' ? 'Владелец проекта' : 'Участник проекта'}${mine ? '. Это вы' : ''}.`),
    canRemove &&
      h(
        'button',
        {
          type: 'button',
          class: 'btn danger wide',
          onclick: () =>
            confirmSheet(
              'Отозвать доступ?',
              `${m.displayName} сразу потеряет доступ к проекту, включая подключённых ассистентов. Задачи и история останутся.`,
              'Отозвать доступ',
              async () => {
                await call(p, 'DELETE', `/projects/${p.id}/members/${m.memberId}`);
                await back(2);
                toast('Доступ отозван');
                pull(p, true);
              },
            ),
        },
        'Отозвать доступ',
      ),
  ]);
}
function inviteSheet(p, trigger, flow) {
  const field = h('input', {
    readonly: true,
    'aria-label': 'Ссылка-приглашение',
    placeholder: 'Создаю ссылку…',
    onfocus: () => field.select(),
  });
  const messengers = [
    ['Telegram', 'https://t.me/share/url?url='],
    ['MAX', 'https://max.ru/:share?text='],
    ['VK Мессенджер', null],
    ['WhatsApp', 'https://wa.me/?text='],
  ];
  const share = h('div', { class: 'inviteApps', role: 'group', 'aria-label': 'Поделиться ссылкой' },
    messengers.map(([name, prefix]) => h('button', {
      type: 'button', disabled: true,
      'aria-label': prefix ? 'Поделиться через ' + name : 'Скопировать ссылку и открыть VK Мессенджер',
      onclick: async () => {
        if (!field.value) return;
        if (prefix) {
          window.open(prefix + encodeURIComponent(field.value), '_blank', 'noopener,noreferrer');
          return;
        }
        if (await copy(field.value)) {
          if (top() === layer) location.assign('https://vk.com/im');
        } else {
          field.focus();
          field.select();
          toast('Скопируй ссылку и вставь её в чат VK');
        }
      },
    })),
  );
  const btn = flow?.submit ?? h('button', { class: 'action', disabled: true }, 'Скопировать ссылку');
  const close = () => {
    pull(p, true);
    if (layer.under?.classList.contains('onboarding')) {
      layer.under.classList.remove('onboarding');
      layer.under.querySelector('.cap button:last-child').replaceChildren(art('dots'));
    }
  };
  const layer = flow?.layer ?? compact('Пригласить в проект', [share, field, btn], trigger, close);
  const panel = layer.el.querySelector('.sheet'),
    key = newId();
  if (flow) {
    const from = panel.offsetHeight;
    motion.get(panel)?.cancel();
    panel.classList.remove('morph-origin');
    panel.classList.add('sharingFlow');
    panel.setAttribute('aria-label', 'Пригласить в проект');
    panel.getAnimations().forEach(a => a.cancel());
    btn.type = 'button';
    btn.disabled = true;
    btn.setAttribute('aria-live', 'polite');
    btn.textContent = 'Скопировать ссылку';
    layer.box.replaceChildren(share, field, btn);
    layer.onClose = close;
    root.append(layer.el);
    open(layer);
    fly(panel, [{height: from + 'px'}, {height: panel.offsetHeight + 'px'}], 400);
    fly(share, [{opacity: 0}, {opacity: 1}], 400);
    fly(field, [{opacity: 0}, {opacity: 1}], 400);
    fly(btn, [{backgroundPosition: '66.667% 50%'}, {backgroundPosition: '33.333% 50%'}], 400);
  }
  async function make() {
    try {
      const i = await call(p, 'POST', '/projects/' + p.id + '/invites', { requestId: key, shared: true });
      field.value = i.url;
      for (const app of share.children) app.disabled = false;
      btn.disabled = false;
      btn.textContent = 'Скопировать ссылку';
      btn.onclick = async () => {
        if (!(await copy(i.url))) {
          field.focus();
          field.select();
          toast('Скопируйте выделенную ссылку');
          return;
        }
        if (top() !== layer) return;
        btn.disabled = true;
        btn.textContent = 'Готово!';
        motion.get(panel)?.cancel();
        panel.classList.add('copied');
        if (flow) fly(btn, [{backgroundPosition: '33.333% 50%'}, {backgroundPosition: '0% 50%'}], 340);
        layer.el.classList.add('success');
        setTimeout(() => {
          if (top() === layer) back();
        }, 1200);
      };
    } catch (e) {
      field.placeholder = e.message;
      btn.disabled = false;
      btn.textContent = 'Повторить';
      btn.onclick = make;
    }
  }
  make();
}
function activity(p, o) {
  const list = h('ul', { class: 'list log' }),
    foot = h('div', { class: 'more' }),
    layer = sheet(o ? 'История объекта' : 'История', skeleton(), {});
  layer.box.classList.add('flush');
  const next = async (cursor) => {
    try {
      await load(p);
      const r = await call(
        p,
        'GET',
        `/projects/${p.id}/activity?limit=30${o ? `&objectId=${o.id}` : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      list.append(
        ...r.items.map((e) => {
          const inner = [
            h('span', { class: `avatar ${tone(e.actor.memberId)}`, 'aria-hidden': 'true' }, initials(e.actor.displayName)),
            h(
              'div',
              {},
              h('strong', {}, e.actor.displayName),
              h('p', {}, e.summary),
              h(
                'span',
                { class: 'meta' },
                [!o && e.object && `«${e.object.title}»`, moment(e.at), CHANNEL[e.channel]].filter(Boolean).join(' · '),
              ),
            ),
          ];
          return h(
            'li',
            {},
            e.object && !e.object.deleted && !o
              ? h('a', { class: 'row', href: `#/p/${p.id}/o/${e.object.id}`, onclick: go(() => openObject(p, e.object.id)) }, inner)
              : h('div', { class: 'row' }, inner),
          );
        }),
      );
      foot.replaceChildren(
        r.nextCursor
          ? h(
              'button',
              { type: 'button', class: 'btn', onclick: (x) => busy(x.currentTarget, () => next(r.nextCursor)) },
              'Показать раньше',
            )
          : '',
      );
      layer.box.replaceChildren(list.children.length ? list : notice('Событий пока нет'), foot);
    } catch (e) {
      if (e.code !== 'GONE') layer.box.replaceChildren(failure(e, () => next(cursor)));
    }
  };
  next();
}

// ---------- Карточка: одна для всех типов, поля берутся из схемы ----------
function showGraph(p, initialId, depth) {
  const content = h('div', { class: 'graph-content' }, skeleton());
  const layer = sheet('Граф знаний', content, { project: p, depth, path: initialId ? undefined : '#/p/' + p.id + '/graph' });
  layer.box.parentElement.classList.add('knowledge-sheet');
  const base = '/projects/' + p.id;
  const open = target => openObject(p, target);
  let graph, revision = 0;
  async function draw() {
    const request = ++revision;
    try {
      await load(p);
      if (request !== revision) return;
      const [{ items }, object] = await Promise.all([
        call(p, 'GET', base + '/graph'),
        initialId && call(p, 'GET', base + '/objects/' + initialId),
      ]);
      if (request !== revision) return;
      graph?.destroy();
      graph = knowledgeGraph({ items, initialId, open, storageKey: p.id + ':' + p.manifest.selfMemberId, previous: graph?.state, typeLabel: type => typeLabel(p, type) });
      content.replaceChildren(graph.root);
      const report = object?.fields.description === 'Инфобот · RAG' && readAnswer(object.fields);
      if (report) content.append(evidence(report, open, object.title));
    } catch (error) {
      if (request === revision) content.replaceChildren(failure(error, draw));
    }
  }
  layer.onChanges = draw;
  layer.onClose = () => { revision++; graph?.destroy(); };
  draw();
}

function chooseMaterial(p, linked, task, attach) {
  const input = h('input', {
    type: 'search',
    'aria-label': task ? 'Найти контекст задачи' : 'Найти материал',
    maxlength: 1000,
    required: true,
  });
  const results = h('div', { 'aria-live': 'polite' }),
    error = h('p', { class: 'error', role: 'alert' });
  const search = h('button', { type: 'submit', class: 'btn' }, 'Найти');
  let active = true;
  const form = h(
    'form',
    {
      class: 'form',
      onsubmit: (e) => {
        e.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        error.textContent = '';
        busy(
          search,
          async () => {
            results.replaceChildren(skeleton(2));
            const found = await call(p, 'POST', '/query', { mode: 'search', projectId: p.id, text, limit: 10 });
            if (!active) return;
            const items = found.items.filter((item) => !linked.has(item.id));
            results.replaceChildren(
              items.length
                ? h(
                    'ul',
                    { class: 'list' },
                    items.map((item) =>
                      h(
                        'li',
                        {},
                        h(
                          'button',
                          {
                            type: 'button',
                            class: 'row',
                            onclick: (e) =>
                              busy(
                                e.currentTarget,
                                async () => {
                                  await attach(item);
                                  if (active) await back();
                                },
                                (failure) => {
                                  error.textContent = failure.message;
                                },
                              ),
                          },
                          icon(item.type),
                          h('div', {}, h('strong', {}, item.title), h('p', {}, typeLabel(p, item.type))),
                        ),
                      ),
                    ),
                  )
                : notice('Ничего не найдено'),
            );
          },
          (failure) => {
            results.replaceChildren();
            error.textContent = failure.message;
          },
        );
      },
    },
    h('label', {}, 'Заметка, файл или другой объект проекта', input),
    search,
    error,
    results,
  );
  sheet(task ? 'Прикрепить материал' : 'Связать с контекстом', form, {
    first: input,
    project: p,
    onClose: () => {
      active = false;
    },
  });
}

function openObject(p, id, depth) {
  const body = h('article', { class: 'column card' }, skeleton(4)),
    kind = heading('Карточка', 'p'),
    editBtn = iconButton('edit', 'Изменить', () => edit(p, o.type, o, def), { hidden: true });
  const el = screen(
    h(
      'header',
      { class: 'bar' },
      iconButton('back', 'Назад', () => back()),
      kind,
      editBtn,
    ),
    h('main', { class: 'scroll' }, body),
  );
  fly(el,[{opacity:0,transform:desktop.matches ? 'none' : 'translateY(25px) scale(.98)'},{opacity:1,transform:'none'}]);
  let o,
    def,
    alive = true;
  const pages = { at: undefined };
  async function show() {
    try {
      await load(p);
      const fresh = await call(p, 'GET', `/projects/${p.id}/objects/${id}`),
        d = await schema(p, fresh.type);
      if (!alive) return;
      o = fresh;
      def = d;
      kind.textContent = def.label;
      editBtn.hidden = def.ownerOnly && p.manifest.role !== 'owner';
      paint();
    } catch (e) {
      if (!alive || e.code === 'GONE') return;
      editBtn.hidden = true;
      body.replaceChildren(
        e.status === 404
          ? notice(
              'Объект недоступен',
              'Он удалён, или ссылка ведёт не туда.',
              h('button', { type: 'button', class: 'btn', onclick: () => back() }, 'Назад'),
            )
          : failure(e, show),
      );
    }
  }
  const save = (patch, button, error) =>
    busy(
      button,
      async () => {
        await mutate(p, { op: 'patch', objectId: id, baseVersion: o.version, patch: { fields: patch } });
        await show();
        pull(p);
      },
      async (e) => {
        const now = e.code === 'VERSION_CONFLICT' && e.details.conflicts[0].current;
        await show();
        (body.querySelector('.quick .error') ?? error).textContent =
          now === false ? e.message : 'Значение успели изменить. Показано актуальное, выберите ещё раз, если нужно другое.';
      },
    );
  function quick() {
    const error = h('p', { class: 'error', role: 'alert' }),
      status = def.fields.status,
      who = def.fields.assigneeId;
    const select = h(
      'select',
      {
        class: 'input',
        'aria-label': who.label,
        onchange: (e) => save({ assigneeId: e.currentTarget.value || null }, e.currentTarget, error),
      },
      memberOptions(p, o.fields.assigneeId),
    );
    return h(
      'section',
      { class: 'quick form' },
      h(
        'div',
        { class: 'choices', role: 'group', 'aria-label': status.label },
        status.options.map((x) =>
          h(
            'button',
            {
              type: 'button',
              class: 'choice',
              'aria-pressed': String(o.fields.status === x.value),
              onclick: (e) => {
                if (o.fields.status !== x.value) save({ status: x.value }, e.currentTarget, error);
              },
            },
            icon(x.value),
            x.label,
          ),
        ),
      ),
      h('div', {class:'taskMeta'}, h('label', {}, who.label, select),
        def.fields.dueDate && h('label', {}, def.fields.dueDate.label,
          h('span', {class:'taskDate'},
            !o.fields.dueDate && h('span',{'aria-hidden':true},'Без срока'),
            h('input', {class:'input',type:'date',value:o.fields.dueDate ?? '',
              onchange:e=>save({dueDate:e.currentTarget.value || null},e.currentTarget,error)})))),
      error,
    );
  }
  function newNote() {
    const note = noteInputs(), key = keyer(), version = o.version;
    const error = h('p', {class:'error',role:'alert'});
    const submit = h('button', {class:'btn main'}, 'Добавить заметку');
    const form = h('form', { class:'form', onsubmit: e => {
      e.preventDefault();
      if (!note.body.value.trim()) { note.body.focus(); return; }
      const object = note.object(o.title);
      busy(submit, async () => {
        await withNote(p, {op:'link',objectId:id,baseVersion:version,relation:'about',toId:'$1'}, object, key(object));
        await back();
        await show();
        pull(p);
      }, e => { error.textContent = e.message; });
    }}, note.title, note.body, error, submit);
    sheet('Новая заметка', form, {project:p, first:note.title});
  }

  function inlineNote(link) {
    const content = h('div', {class:'taskNoteText'});
    const box = h('details', {class:'taskNote'}, h('summary', {}, icon('note'), link.title),
      content, h('a',{href:`#/p/${p.id}/o/${link.id}`,onclick:go(()=>openObject(p,link.id))},'Открыть заметку'));
    let loading = false;
    async function read() {
      if (loading || !box.open) return;
      loading = true;
      content.replaceChildren(skeleton(1));
      try {
        const note = await call(p, 'GET', `/projects/${p.id}/objects/${link.id}`);
        content.replaceChildren(markdown(note.fields.body || note.fields.summary || 'Нет текста'));
      } catch (e) { content.replaceChildren(failure(e,read)); }
      finally { loading = false; }
    }
    box.addEventListener('toggle', read);
    return box;
  }

  function linkContext() {
    const relation = o.type === 'task' ? 'about' : 'context';
    const linked = new Set(o.links.filter(l => l.relation === relation).map(l => l.toId));
    linked.add(id);
    chooseMaterial(p, linked, o.type === 'task', async item => {
      await mutate(p, { op: 'link', objectId: id, baseVersion: o.version, relation, toId: item.id });
      await show();
      pull(p);
    });
  }
  function handoff() {
    const url = (target) => new URL(`#/p/${p.id}/o/${target}`, location.href).href;
    const links = o.links.filter((link) => link.relation === 'about');
    const node = o.links.find((l) => l.relation === 'routed_to');
    const lines = [
      o.title,
      url(o.id),
      `Статус: ${STATUS[o.fields.status] ?? o.fields.status}`,
      `Исполнитель: ${person(p, o.fields.assigneeId)?.displayName ?? (o.fields.assigneeId ? 'Бывший участник' : 'Не назначен')}`,
      node && `Нода: ${node.title} — ${url(node.toId)}`,
      o.fields.result && `Результат: ${o.fields.result}`,
      o.fields.dueDate && `Срок: ${day(o.fields.dueDate)}`,
      links.length && ['\nКонтекст', ...links.map((link) => `• ${link.title} — ${url(link.toId)}`)].join('\n'),
    ];
    const text = lines.filter(Boolean).join('\n');
    const field = h('textarea', { class: 'input', rows: 8, readonly: true, 'aria-label': 'Сводка задачи' });
    field.value = text;
    sheet(
      'Передать задачу',
      h(
        'div',
        { class: 'form' },
        field,
        h(
          'button',
          {
            type: 'button',
            class: 'btn main',
            onclick: async () => {
              if (await copy(text)) toast('Сводка скопирована');
              else {
                field.focus();
                field.select();
                toast('Скопируйте выделенный текст');
              }
            },
          },
          icon('copy'),
          'Скопировать сводку',
        ),
      ),
      { project: p },
    );
  }
  function paint() {
    const isTask = o.type === 'task',
      skip = isTask ? ['status', 'assigneeId', 'dueDate'] : o.file ? ['mime', 'size'] : [];
    const groups = Object.create(null);
    const report = isTask && o.fields.description === 'Инфобот · RAG' && readAnswer(o.fields);
    const extra = nodePanel(p).controls(o);
    if(report) {
      skip.push('description','result');
      if(report.mode !== 'insufficient' && report.sources.length) extra.push(
        h('button',{type:'button',class:'btn',onclick:()=>edit(p,'shared_context',null,null,{
          title:o.title,body:report.answer+'\n\n'+report.sources.map((s,i)=>'['+(i+1)+'] '+s.title+' · v'+s.version).join('\n')
        },o.id)},icon('shared_context'),'В память проекта'));
    }
    const unlink = (l) =>
      !editBtn.hidden &&
      l.toId &&
      ['about', 'context'].includes(l.relation) &&
      iconButton('close', 'Убрать связь с «' + l.title + '»', (e) =>
        busy(e.currentTarget, async () => {
          await mutate(p, { op: 'unlink', objectId: id, baseVersion: o.version, relation: l.relation, toId: l.id });
          await show();
          pull(p);
        }),
      );
    for (const l of o.links) (groups[isTask && l.relation === 'about' ? 'Материалы' : def.relations[l.relation]?.label ?? l.relation] ??= []).push({ id: l.toId, ...l });
    for (const l of o.incoming) (groups[PLURAL[l.type] ?? typeLabel(p, l.type)] ??= []).push({ id: l.fromId, ...l });
    const name = (el) => el.getAttribute('aria-label') ?? el.getAttribute('href') ?? el.textContent,
      focus = body.contains(document.activeElement) && name(document.activeElement);
    body.replaceChildren(
      h('h1', {}, o.title),
      ...o.sources.map(source),
      isTask ? quick() : '',
      report ? h('section',{class:'answer-card'},h('h2',{},'Ответ Инфобота'),h('p',{class:'text'},report.answer),
        evidence(report,target=>openObject(p,target),o.title)) : '',
      ...Object.entries(def.fields)
        .filter(([k]) => !(['task','note'].includes(o.type) && ['contextTail','planConfidence','planBasis'].includes(k)) && !skip.includes(k) && o.fields[k] !== undefined && o.fields[k] !== null && o.fields[k] !== '')
        .map(([k, f]) => h('section', {}, o.type === 'note' && k === 'body' ? null : h('h2', {}, f.label), value(p, f, o.fields[k]))),
      ['task','note'].includes(o.type) && (o.fields.contextTail || o.fields.planBasis) ?
        h('details',{class:'taskReason'},h('summary',{}, isTask ? 'Почему это важно' : 'Предыстория'),
          ...[o.fields.contextTail,o.fields.planBasis].filter(Boolean).map(text=>h('p',{class:'text'},text))) : '',
      o.file ? filePart(p, o, pages, () => alive) : '',
      !(isTask || def.relations.context || extra.length) ? '' :
        h(
          'div',
          { class: 'actions' },
          !isTask && extra,
          !editBtn.hidden &&
            (def.relations.about || def.relations.context) &&
            h('button', { type: 'button', class: 'btn', onclick: linkContext }, isTask ? 'Прикрепить материал' : 'Связать с контекстом'),
          isTask && !editBtn.hidden && def.relations.about && h('button',{type:'button',class:'btn',onclick:newNote},'Добавить заметку'),
        ),
      ...Object.entries(groups).map(([label, items]) =>
        h(
          'section',
          {},
          h('h2', {}, label),
          h(
            'ul',
            { class: 'list' },
            items.map((l) =>
              h(
                'li',
                { class: 'linked' },
                isTask && l.type === 'note' && l.relation === 'about' && l.toId ? inlineNote(l) : h(
                  'a',
                  { class: 'row', href: `#/p/${p.id}/o/${l.id}`, onclick: go(() => openObject(p, l.id)) },
                  icon(l.type),
                  h('div', {}, h('strong', {}, l.title)),
                ),
                unlink(l),
              ),
            ),
          ),
        ),
      ),
      h(
        'section',
        {},
        h(
          'p',
          { class: 'meta' },
          `Обновлено ${moment(o.updatedAt)}${person(p, o.updatedBy) ? ` · ${person(p, o.updatedBy).displayName}` : ''}`,
        ),
        h(
          'div',
          { class: 'actions' },
          isTask && h('button', { type: 'button', class: 'btn', onclick: handoff }, 'Передать задачу'),
          isTask && extra,
          h('button', { type: 'button', class: 'btn', onclick: () => activity(p, o) }, icon('history'), 'История'),
          h('button', { type: 'button', class: 'btn', onclick: () => showGraph(p, id) }, icon('graph'), 'Граф знаний'),
          !editBtn.hidden &&
            h(
              'button',
              {
                type: 'button',
                class: 'btn danger',
                onclick: () =>
                  confirmSheet(
                    `Удалить «${o.title}»?`,
                    'Объект исчезнет у всех участников. Запись об удалении останется в истории.',
                    'Удалить',
                    async () => {
                      await mutate(p, { op: 'delete', objectId: id, baseVersion: o.version });
                      await back(2);
                      toast('Удалено');
                      pull(p);
                    },
                  ),
              },
              'Удалить',
            ),
        ),
      ),
    );
    if (focus) [...body.querySelectorAll('button, select, a')].find((el) => name(el) === focus)?.focus({ preventScroll: true });
  }
  const layer = {
    el,
    first: kind,
    project: p,
    escape: true,
    onChanges: (changed) => {
      if (!changed || [...changed].some(([k, c]) => k !== id || c.version > (o?.version ?? 0))) return show();
    },
    onClose: () => {
      alive = false;
    },
  };
  if (depth) mount(layer, depth);
  else {
    // После перезагрузки карточки восстанавливаем именно тот раздел, откуда её открыли.
    const from = projectRoute.exec(location.hash);
    const section = from?.[1] === p.id && from[3];
    open(layer, `#/p/${p.id}/o/${id}`, section ? { section } : {});
  }
  show();
}
function source(s) {
  const stale = s.status === 'unverified',
    name = [s.url ? outLink(s.url, s.source) : s.source, s.trusted ? ' (доверенный источник)' : ''];
  return h(
    'p',
    { class: `source${stale ? ' stale' : ''}` },
    icon(stale ? 'alert' : 'check'),
    h(
      'span',
      {},
      name,
      stale ? `. Сейчас недоступен, показана версия, проверенная ${day(s.checkedAt)}` : `, проверено ${day(s.checkedAt)}`,
    ),
  );
}
function value(p, f, v) {
  if (f.type === 'markdown') return markdown(v);
  if (f.type === 'date') return h('p', {}, day(v));
  if (f.type === 'datetime') return h('p', {}, moment(v));
  if (f.type === 'member') return h('p', {}, person(p, v)?.displayName ?? 'Бывший участник');
  if (f.type === 'enum') return h('p', {}, f.options?.find((x) => x.value === v)?.label ?? v);
  if (f.type === 'boolean') return h('p', {}, v ? 'Да' : 'Нет');
  if (f.type === 'url') return h('p', {}, outLink(v, v));
  return h('p', { class: 'text' }, Array.isArray(v) ? v.join(', ') : String(v));
}
const memberOptions = (p, id) => [
  h('option', { value: '', selected: !id }, 'Не назначен'),
  id && !person(p, id) && h('option', { value: id, selected: true, disabled: true }, 'Бывший участник'),
  ...p.members.map((m) => h('option', { value: m.memberId, selected: m.memberId === id }, m.displayName)),
];
function filePart(p, o, pages, alive) {
  const box = h('section', {}),
    path = `/projects/${p.id}/files/${o.id}`;
  const show = async (page) => {
    try {
      const f = await call(p, 'GET', `${path}${page ? `?page=${page}` : ''}`);
      if (!alive()) return;
      pages.at = page;
      const wait = ['pending', 'processing'].includes(f.status);
      box.replaceChildren(
        h('h2', {}, f.pageCount > 1 ? `Текст, страница ${f.page} из ${f.pageCount}` : 'Текст'),
        wait
          ? h('p', { class: 'meta', role: 'status' }, 'Извлекаем текст. Файл уже можно скачать.')
          : f.text === null
            ? h('p', { class: 'source stale' }, icon('alert'), h('span', {}, f.explanation))
            : h('div', { class: 'page' }, f.mime === 'text/markdown' ? markdown(f.text) : h('p', { class: 'text' }, f.text)),
        f.pageCount > 1
          ? h(
              'div',
              { class: 'pager' },
              h(
                'button',
                {
                  type: 'button',
                  class: 'btn quiet',
                  disabled: f.page === 1,
                  onclick: (e) => busy(e.currentTarget, () => show(f.page - 1)),
                },
                'Назад',
              ),
              h(
                'button',
                {
                  type: 'button',
                  class: 'btn quiet',
                  disabled: !f.nextPage,
                  onclick: (e) => busy(e.currentTarget, () => show(f.nextPage)),
                },
                'Дальше',
              ),
            )
          : '',
        h(
          'div',
          { class: 'actions' },
          h(
            'button',
            {
              type: 'button',
              class: 'btn',
              onclick: (e) =>
                busy(e.currentTarget, async () => {
                  const { downloadUrl } = await call(p, 'GET', `${path}?download=1`);
                  h('a', { href: new URL(downloadUrl).pathname, download: '' }).click();
                }),
            },
            icon('download'),
            `Скачать, ${size(f.size)}`,
          ),
          f.status === 'failed' &&
            !['NO_TEXT', 'TOO_LONG'].includes(f.reason) &&
            h(
              'button',
              {
                type: 'button',
                class: 'btn',
                onclick: (e) =>
                  busy(e.currentTarget, async () => {
                    await call(p, 'POST', `${path}/retry`);
                    await show();
                  }),
              },
              'Обработать ещё раз',
            ),
        ),
      );
      if (wait) setTimeout(() => alive() && box.isConnected && show(page), 1500);
    } catch (e) {
      if (e.code !== 'GONE') box.replaceChildren(failure(e, () => show(page)));
    }
  };
  box.append(skeleton(1));
  show(pages.at);
  return box;
}

// ---------- Создание и правка ----------
function chooseType(p, types) {
  sheet(
    'Что добавить?',
    h(
      'ul',
      { class: 'list' },
      types.map((t) =>
        h(
          'li',
          {},
          h(
            'button',
            {
              type: 'button',
              class: 'row',
              onclick: async () => {
                await back();
                if (t === 'file') upload(p);
                else edit(p, t);
              },
            },
            icon(t),
            h('div', {}, h('strong', {}, typeLabel(p, t)), h('p', {}, p.manifest.types.find((x) => x.type === t)?.description)),
          ),
        ),
      ),
    ),
  );
}
async function edit(p, type, o, def, initial = {}, sourceId) {
  try {
    def ??= await schema(p, type);
  } catch (e) {
    if (e.code !== 'GONE') toast(e.message);
    return;
  }
  const mobileTask = !desktop.matches && !o && type === 'task';
  const quick = !o && (desktop.matches || mobileTask);
  const key = `draft:${p.id}:${o?.id ?? type}${sourceId?':'+sourceId:''}`,
    saved = JSON.parse(sessionStorage.getItem(key) ?? 'null'),
    draft = saved && Object.keys(saved.values).length ? saved : null,
    base = { title: o?.title ?? '', ...(o?.fields ?? {}) },
    controls = {},
    disputes = {};
  const note = !o && type === 'task' && def.relations.about ? noteInputs(draft?.note) : null;
  const materials = note ? [...(draft?.materials ?? [])] : [];
  let version = draft?.version ?? o?.version;
  const requestKey = keyer();
  const fields = { title: { type: 'text', label: 'Название', required: true }, ...def.fields },
    error = h('p', { class: 'error', role: 'alert' });
  const read = (f, c) =>
    f.type === 'boolean'
      ? c.checked
      : f.type === 'number'
        ? c.value === ''
          ? null
          : Number(c.value)
        : f.type === 'tags'
          ? c.value.trim()
            ? c.value
                .split(',')
                .map((x) => x.trim())
                .filter(Boolean)
            : null
          : f.type === 'datetime'
            ? c.value
              ? new Date(c.value).toISOString()
              : null
            : c.value.trim() === ''
              ? null
              : c.value;
  const write = (f, c, v) => {
    if (f.type === 'boolean') c.checked = !!v;
    else if (f.type === 'datetime') {
      const d = v && new Date(v);
      c.value = d ? new Date(d - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '';
    } else c.value = Array.isArray(v) ? v.join(', ') : (v ?? '');
  };
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const changed = () =>
    Object.fromEntries(
      Object.entries(controls)
        .map(([k, c]) => [k, k === 'title' ? c.value.replace(/\s+/g, ' ').trim() : read(fields[k], c)])
        .filter(([k, v]) => !same(v, fields[k].type === 'boolean' && !(k in base) ? false : base[k])),
    );
  const control = (k, f) => {
    const a = { class: `input${f.type === 'markdown' ? ' tall' : ''}`, name: k, required: f.required };
    if (f.type === 'enum')
      return h(
        'select',
        a,
        !f.required && h('option', { value: '' }, 'Не указано'),
        f.options.map((x) => h('option', { value: x.value }, x.label)),
      );
    if (f.type === 'member') return h('select', a, memberOptions(p, base[k]));
    if (f.type === 'boolean') return h('input', { type: 'checkbox', name: k });
    if (['date', 'number', 'url'].includes(f.type))
      return h('input', { ...a, type: f.type, step: f.type === 'number' ? 'any' : undefined });
    if (f.type === 'datetime') return h('input', { ...a, type: 'datetime-local' });
    return h('textarea', { ...a, rows: f.type === 'markdown' ? 6 : 1, ...(k === 'title' ? { maxlength: 300 } : {}) });
  };
  const rows = Object.entries(fields)
    .filter(([k, f]) => !f.readOnly && !(['task','note'].includes(type) && ['contextTail','planConfidence','planBasis'].includes(k)))
    .map(([k, f]) => {
      const c = (controls[k] = control(k, f));
      write(
        f,
        c,
        draft && k in draft.values ? draft.values[k] : k in base && (o || base[k]) ? base[k] : o ? null : (initial[k] ?? f.default),
      );
      disputes[k] = h('div', { class: 'dispute', hidden: true });
      return h('div', { class: 'field' }, h('label', {}, f.label, c), f.description && h('small', {}, f.description), disputes[k]);
    });
  const submit = h('button', { class: 'btn main wide' }, o ? 'Сохранить' : 'Создать');
  const form = h(
    'form',
    {
      class: quick ? 'form' : 'form column',
      oninput: () => sessionStorage.setItem(key, JSON.stringify({ version, values: changed(), note: note?.read(), materials })),
      onsubmit: (e) => {
        e.preventDefault();
        busy(submit, send, failed);
      },
    },
    draft &&
      h(
        'p',
        { class: 'source stale' },
        icon('alert'),
        h(
          'span',
          {},
          'Восстановлены несохранённые правки. ',
          h(
            'button',
            {
              type: 'button',
              class: 'btn quiet',
              onclick: async () => {
                sessionStorage.removeItem(key);
                await back();
                edit(p, type, o, def);
              },
            },
            'Убрать их',
          ),
        ),
      ),
    rows,
    error,
    submit,
  );
  if(sourceId)form.prepend(h('p',{class:'meta'},'Проверьте текст перед сохранением. Запись и исходная задача войдут в общий контекст всех нод.'));
  async function send() {
    error.textContent = '';
    const { title, ...rest } = changed();
    if (o && title === undefined && !Object.keys(rest).length) {
      sessionStorage.removeItem(key);
      await back();
      return;
    }
    const op = o
      ? {
          op: 'patch',
          objectId: o.id,
          baseVersion: version,
          patch: { ...(title === undefined ? {} : { title: title ?? '' }), ...(Object.keys(rest).length ? { fields: rest } : {}) },
        }
      : {
          op: 'create',
          object: { type, title: title ?? '', ...(sourceId ? {links:[{relation:'context',toId:sourceId}]} : {}), fields: Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== null)) },
        };
    const attached = note && (note.title.value.trim() || note.body.value.trim());
    if (attached && !note.body.value.trim()) {
      note.body.closest('details').open = true;
      note.body.focus();
      error.textContent = 'Заполните текст заметки или уберите её название.';
      return;
    }
    if (materials.length) op.object.links = materials.map(item => ({relation:'about',toId:item.id}));
    if (attached) op.object.links = [...(op.object.links ?? []), {relation:'about',toId:'$1'}];
    const r = attached
      ? await withNote(p, op, note.object(op.object.title), requestKey([op,note.read()]))
      : await mutate(p, op, requestKey(op));
    sessionStorage.removeItem(key);
    await back();
    toast('Сохранено');
    if (!o && (!quick || mobileTask)) openObject(p, r.objectId);
    pull(p);
  }
  function failed(e) {
    error.textContent = e.message;
    if (e.code !== 'VERSION_CONFLICT') return;
    version = e.details.currentVersion;
    for (const c of e.details.conflicts) {
      const k = c.path.replace(/^fields\./, ''),
        box = disputes[k];
      base[k] = c.current ?? undefined;
      if (!box) continue;
      box.hidden = false;
      box.replaceChildren(
        h('strong', {}, 'Пока вы редактировали, поле изменили. Сейчас в проекте:'),
        c.current === null
          ? h('p', {}, 'Пусто')
          : fields[k].type === 'markdown'
            ? h('p', { class: 'text' }, c.current)
            : value(p, fields[k], c.current),
        h(
          'button',
          {
            type: 'button',
            class: 'btn',
            onclick: () => {
              write(fields[k], controls[k], c.current);
              box.hidden = true;
              controls[k].focus();
            },
          },
          'Взять это значение',
        ),
      );
    }
    error.textContent = 'Ваш текст на месте. Сравните спорные поля и сохраните ещё раз: останется то, что в форме.';
    form.querySelector('.dispute:not([hidden])')?.scrollIntoView({ block: 'center' });
  }
  if (quick) {
    const main = type === 'task' ? 'description' : 'body';
    const extra = h('details', { class: 'creation-details' }, h('summary', {}, 'Подробнее'));
    const group = h('div', { class: 'form' });
    extra.append(group);
    for (const [k, c] of Object.entries(controls)) {
      const row = c.closest('.field');
      if (mobileTask && k === 'title') {
        c.placeholder = 'Название задачи';
        c.setAttribute('aria-label', c.placeholder);
        row.replaceChildren(c, disputes[k]);
      } else if (k === 'title' || (!mobileTask && k === main)) {
        c.placeholder = k === 'title' ? 'Название' : fields[k].label;
        c.setAttribute('aria-label', fields[k].label);
        c.style.cssText = 'background:var(--bg);border:0;border-radius:20px;padding:12px 18px';
        if (k === main) c.style.minHeight = '96px';
        row.replaceChildren(c, disputes[k]);
      } else if (!fields[k].required || c.value) {
        group.append(row);
        if (draft && k in draft.values && (!mobileTask || draft.values[k] !== fields[k].default)) extra.open = true;
      }
    }
    if (note) {
      const list = h('div',{class:'taskMaterials'});
      const refresh = () => {
        list.replaceChildren(...materials.map(item=>h('div',{class:'row'},icon(item.type),
          h('strong',{},item.title),iconButton('close','Убрать '+item.title,()=>{
            materials.splice(materials.indexOf(item),1);
            refresh();
            form.dispatchEvent(new Event('input'));
          }))));
      };
      refresh();
      const add = h('button',{type:'button',class:'btn quiet',onclick:()=>{
        chooseMaterial(p,new Set(materials.map(item=>item.id)),true,item=>{
          materials.push({id:item.id,title:item.title,type:item.type});
          refresh();
          form.dispatchEvent(new Event('input'));
        });
      }},'Прикрепить материал');
      const hasDraft = draft?.note?.title || draft?.note?.body;
      const title = h('summary', {}, 'Добавить заметку');
      const update = () => { title.textContent = note.title.value.trim() || (note.body.value.trim() ? 'Заметка к задаче' : 'Добавить заметку'); };
      const clear = h('button',{type:'button',class:'btn quiet',onclick:()=>{
        note.title.value = note.body.value = '';
        panel.open = false;
        note.body.dispatchEvent(new Event('input',{bubbles:true}));
        title.focus();
      }},'Убрать заметку');
      const panel = h('details',{class:'creation-details taskAttachment',open:!!hasDraft,oninput:update},
        title,h('div',{class:'form'},note.title,note.body,clear));
      update();
      form.insertBefore(panel,error);
      form.insertBefore(list,error);
      form.insertBefore(add,error);
    }
    if (group.childElementCount) form.insertBefore(extra, note ? form.querySelector('.taskAttachment') : error);
    form.addEventListener('invalid', e => {
      if (extra.contains(e.target)) extra.open = true;
    }, true);
    submit.textContent = type === 'task' ? 'Создать задачу' : type === 'note' ? 'Создать заметку' : 'Создать';
    if (mobileTask) {
      document.getElementById('toast').classList.remove('shown');
      submit.className = 'action';
      const layer = sheet('Новая задача', form, { project: p, first: controls.title });
      layer.el.querySelector('.sheet').classList.add('compact', 'taskComposer');
      layer.el.querySelector('header').hidden = true;
      return;
    }
    sheet(type === 'task' ? 'Новая задача' : type === 'note' ? 'Новая заметка' : def.label, form, { project: p, first: controls.title });
    return;
  }
  open({
    el: screen(
      h(
        'header',
        { class: 'bar' },
        iconButton('close', 'Закрыть', () => back()),
        heading(o ? 'Изменить' : def.label),
        '',
      ),
      h('main', { class: 'scroll' }, form),
    ),
    project: p,
    escape: true,
    first: o ? undefined : controls.title,
  });
}
function upload(p) {
  const MIME = { pdf: 'application/pdf', md: 'text/markdown', markdown: 'text/markdown', txt: 'text/plain' },
    id = newId(),
    error = h('p', { class: 'error', role: 'alert' });
  const input = h('input', { class: 'input', type: 'file', accept: '.pdf,.md,.markdown,.txt', required: true });
  sheet(
    'Загрузить файл',
    h(
      'form',
      {
        class: 'form',
        onsubmit: (e) => {
          e.preventDefault();
          error.textContent = '';
          busy(
            e.submitter,
            async () => {
              const f = input.files[0],
                mime = MIME[f.name.split('.').pop().toLowerCase()],
                max = p.manifest.limits.fileBytes;
              if (!mime) throw new ApiError(422, { code: 'TYPE', message: 'Поддерживаются PDF, Markdown и текст.' });
              if (!f.size || f.size > max)
                throw new ApiError(422, {
                  code: 'SIZE',
                  message: f.size ? `Файл больше ${size(max)}. Разделите его на части.` : 'Файл пустой.',
                });
              const up = await call(p, 'POST', `/projects/${p.id}/files/prepare`, { name: f.name, mime, size: f.size, requestId: id });
              const sent = await fetch(new URL(up.url).pathname, { method: 'PUT', body: f }).catch(() => null);
              if (!sent?.ok) throw new ApiError(0, { code: 'NETWORK', message: 'Файл не передан. Проверьте интернет и повторите.' });
              const { fileId } = await call(p, 'POST', `/projects/${p.id}/files/complete`, { uploadId: up.uploadId, requestId: id });
              await back();
              toast('Файл загружен');
              openObject(p, fileId);
              pull(p);
            },
            (x) => {
              error.textContent = x.message;
            },
          );
        },
      },
      h(
        'label',
        {},
        'PDF, Markdown или текст',
        input,
        h('small', {}, `Не больше ${size(p.manifest.limits.fileBytes)}. Содержимое увидят все участники проекта.`),
      ),
      error,
      h('button', { class: 'btn main wide' }, 'Загрузить'),
    ),
  );
}

// ---------- Вход, приглашение, подключение клиента ----------
const privacyLink = () =>
  h('a', { class: 'privacy-link', href: '/privacy.html', target: '_blank', rel: 'noopener' }, 'Политика конфиденциальности');
const gate = (title, ...kids) => {
  stack.length = 0;
  const t = heading(title);
  root.replaceChildren(h('div', { class: 'screen' }, h('main', { class: 'scroll' }, h('div', { class: 'gate' }, mark(), t, kids))));
  t.focus();
};
function credentials(token, done, signup = false) {
  let fresh = !!token || signup;
  const box = h('div', {}),
    field = (label, name, a, hint) =>
      h('label', {}, label, h('input', { class: 'input', name, required: true, ...a }), hint && h('small', {}, hint));
  const url = new URL(location.href),
    failed = url.searchParams.get('signin_error') === '1';
  if (failed) {
    url.searchParams.delete('signin_error');
    history.replaceState(history.state, '', url);
  }
  const social = h('div', { class: 'form social-sign-in', hidden: true, role: 'group', 'aria-label': 'Вход через другие сервисы' });
  api('GET', '/auth/providers')
    .then(({ providers }) => {
      const labels = { github: 'GitHub', google: 'Google' };
      const query = new URLSearchParams({ return_to: url.pathname + url.search + url.hash });
      social.replaceChildren(
        ...providers.map((p) => h('a', { class: 'btn wide', href: `/auth/social/${p}/start?${query}` }, `Войти через ${labels[p]}`)),
      );
      social.hidden = social.childElementCount === 0;
    })
    .catch(() => {});
  const show = () => {
    const endpoint = fresh ? (token ? '/auth/register' : '/auth/signup') : '/auth/login';
    const error = h(
      'p',
      { class: 'error', role: 'alert' },
      failed ? 'Не удалось войти через внешний сервис. Попробуйте ещё раз.' : '',
    );
    box.replaceChildren(
      h(
        'form',
        {
          class: 'form',
          'aria-label': fresh ? 'Регистрация' : 'Вход',
          onsubmit: (e) => {
            e.preventDefault();
            error.textContent = '';
            const v = Object.fromEntries(new FormData(e.currentTarget));
            busy(
              e.submitter,
              async () => {
                await api('POST', endpoint, fresh && token ? { ...v, token } : v);
                await done();
              },
              (x) => {
                error.textContent = x.message;
              },
            );
          },
        },
        fresh && field('Имя и фамилия', 'name', { autocomplete: 'name', maxlength: 120 }, 'Так вас увидят участники проекта'),
        field('Логин', 'login', {
          autocomplete: 'username',
          autocapitalize: 'none',
          minlength: 3,
          maxlength: 120,
          spellcheck: 'false',
        }),
        field(
          'Пароль',
          'password',
          {
            type: 'password',
            autocomplete: fresh ? 'new-password' : 'current-password',
            maxlength: 200,
            ...(fresh ? { minlength: 10 } : {}),
          },
          fresh && 'Не короче 10 символов',
        ),
        error,
        h('button', { class: 'btn main wide' }, fresh ? 'Создать учётную запись' : 'Войти'),
        h(
          'button',
          {
            type: 'button',
            class: 'btn quiet',
            onclick: () => {
              fresh = !fresh;
              show();
              box.querySelector('input')?.focus();
            },
          },
          fresh ? 'У меня уже есть учётная запись' : token ? 'Создать новую учётную запись' : 'Регистрация',
        ),
      ),
      social,
      privacyLink(),
    );
  };
  show();
  return box;
}
// Demo only. Invitations keep their guest path when the public demo ends.
const demoGuestAccess = true;
const isGuest = user => /^guest-[a-f0-9]{32}$/.test(user?.login);
async function guestSession(token) {
  const start = async () => {
    const current = await whoami();
    if (current) return current;
    const id = newId();
    const account = { name: 'Гость ' + id.slice(0, 4).toUpperCase(), login: 'guest-' + id, password: newId() + newId() };
    // Only the existing HttpOnly session cookie persists.
    const { user } = await api('POST', token ? '/auth/register' : '/auth/signup', token ? { ...account, token } : account);
    return user;
  };
  return navigator.locks ? navigator.locks.request('zamysel-guest', start) : start();
}
async function inviteGate(token) {
  const pending = h('main', { class: 'welcome', role: 'status', 'aria-label': 'Загрузка проекта' });
  root.replaceChildren(pending);
  const delay = setTimeout(() => {
    if (pending.isConnected) pending.append(h('section', {}, h('p', {}, 'Открываем проект…')));
  }, 900);
  const leave = () => {
    sessionStorage.removeItem('invite');
    boot();
  };
  try {
    const i = await api('POST', '/invites/preview', { token });
    await guestSession(token);
    const accept = async () => {
      const r = await api('POST', '/invites/accept', { token });
      sessionStorage.removeItem('invite');
      history.replaceState(null, '', `#/p/${r.projectId}`);
      const route = location.hash;
      const manifest = await api('GET', `/projects/${r.projectId}/manifest`).catch(() => null);
      if (location.hash !== route) return;
      const [glyph, c] = /^\d[0-4]$/.test(manifest?.icon) ? [...manifest.icon].map(Number) : [0, 0];
      welcome(root, manifest?.name ?? i.projectName, emblem(glyph, c), colors[c], boot, r.projectId);
    };
    await accept();
  } catch (e) {
    if (e.code !== 'NETWORK') sessionStorage.removeItem('invite');
    gate(
      'Приглашение не открылось',
      h('p', {}, e.message),
      h(
        'button',
        { type: 'button', class: 'btn', onclick: e.code === 'NETWORK' ? () => inviteGate(token) : leave },
        e.code === 'NETWORK' ? 'Повторить' : 'Перейти в «Замысел»',
      ),
    );
  } finally {
    clearTimeout(delay);
  }
}
async function consentGate(id) {
  gate('Подключение ассистента', skeleton(2));
  try {
    const user = await whoami();
    if (!user)
      return gate(
        'Войдите, чтобы подключить ассистента',
        credentials(null, () => consentGate(id)),
      );
    const c = await api('GET', `/oauth/consent?id=${encodeURIComponent(id)}`),
      answer = (approve) => (e) =>
        busy(e.currentTarget, async () => {
          location.href = (await api('POST', '/oauth/consent', { id, approve })).redirect;
        });
    gate(
      `Подключить «${c.client}»?`,
      h(
        'p',
        {},
        `Клиент сможет читать и менять ваши проекты от имени «${user.name}», с вашими правами. Нового участника это не создаёт. Отключить его можно в настройках.`,
      ),
      h('p', {}, `После подтверждения вы вернётесь на ${c.returnTo}. Подтверждайте, только если вы сами начали подключение.`),
      h(
        'div',
        { class: 'form' },
        h('button', { type: 'button', class: 'btn main wide', onclick: answer(true) }, 'Подключить'),
        h('button', { type: 'button', class: 'btn wide', onclick: answer(false) }, 'Отказаться'),
      ),
    );
  } catch (e) {
    gate(
      'Не получилось подключить',
      h('p', {}, e.message),
      h('button', { type: 'button', class: 'btn', onclick: () => location.replace('/') }, 'Перейти в «Замысел»'),
    );
  }
}
async function whoami() {
  try {
    return (await api('GET', '/me')).user;
  } catch (e) {
    if (e.status === 401) return null;
    throw e;
  }
}

// ---------- Запуск и адреса ----------
const projectRoute = /^#\/p\/([\w-]+)(?:\/o\/([\w-]+)|\/(nodes|memory|graph))?$/;
function route(depth, entered = false) {
  const m = projectRoute.exec(location.hash);
  if (!m) return;
  const [, projectId, objectId] = m;
  const section = objectId ? history.state?.section : m[3];
  if (!depth) history.replaceState({ depth: 0 }, '', '#/');
  const roomDepth = objectId && depth ? depth - 1 : depth;
  if (section === 'graph') {
    // Ссылка ведёт в диалог поверх проекта. При перезагрузке обе записи уже есть.
    const restore = !entered && roomDepth > 1;
    if (depth && !restore) history.replaceState({ depth }, '', '#/p/' + projectId);
    openProject(projectId, restore ? roomDepth - 1 : roomDepth);
    showGraph(project(projectId), undefined, restore ? roomDepth : undefined);
  } else if (!depth || roomDepth) openProject(projectId, roomDepth, false, null, section);
  if (objectId) openObject(project(projectId), objectId, depth);
}
async function boot() {
  const invite = /^#invite=([\w-]+)$/.exec(location.hash)?.[1],
    consent = new URLSearchParams(location.search).get('oauth_request');
  if (invite) {
    sessionStorage.setItem('invite', invite);
    history.replaceState(null, '', '/');
  } // секрет не остаётся в адресе
  if (consent) return consentGate(consent);
  if (sessionStorage.getItem('invite')) return inviteGate(sessionStorage.getItem('invite'));
  try {
    const params = new URLSearchParams(location.search);
    const section = projectRoute.exec(location.hash)?.[3];
    const direct = demoGuestAccess && !section && !params.has('login') && params.get('signup') !== '1' && !params.has('signin_error');
    me = direct ? await guestSession() : await whoami();
  } catch (e) {
    return gate('Не удалось открыть «Замысел»', h('p', {}, e.message), h('button', { type: 'button', class: 'btn', onclick: boot }, 'Повторить'));
  }
  if (!me)
    return gate(
      'Физтех.Замысел',
      h('p', {}, 'Войдите или зарегистрируйтесь, чтобы создать свой проект. Для участия в проекте команды откройте приглашение.'),
      credentials(null, boot, new URLSearchParams(location.search).get('signup') === '1'),
    );
  const most = new URLSearchParams(location.search).get('most');
  if(most && /^[a-f0-9-]{36}$/.test(most))return location.replace('/most/'+most);
  root.replaceChildren();
  stack.length = 0;
  projects.clear();
  const depth = here();
  if (!history.state) history.replaceState({ depth: 0 }, '', location.hash || '#/');
  home();
  route(depth);
}
boot();

