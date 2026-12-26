// Общие элементы интерфейса. Текст попадает в DOM только как текст: разметка из данных не исполняется.
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'textContent') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false));
  return el;
}

const PATHS = {
  graph: 'M12 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM12 8v4H6v4M12 12h6v4',
  node: 'M4 3h16v7H4zM4 14h16v7H4zM7 6.5h.2M7 17.5h.2M12 10v4',
  shared_context: 'M3 6a9 3 0 1 0 18 0 9 3 0 1 0-18 0M3 6v12a9 3 0 0 0 18 0V6M3 12a9 3 0 0 0 18 0',
  node_template: 'M4 4h16v16H4zM4 10h16M10 10v10',
  route: 'M4 6h12a3 3 0 0 1 0 6H8a3 3 0 0 0 0 6h12M16 14l4 4-4 4',
  back: 'M15 5l-7 7 7 7', chevron: 'M7 10l5 5 5-5', close: 'M6 6l12 12M18 6L6 18', plus: 'M12 5v14M5 12h14', check: 'M5 12.5l4.5 4.5L19 7.5',
  search: 'M11 4.5a6.5 6.5 0 1 1 0 13a6.5 6.5 0 0 1 0-13M16 16l4 4', history: 'M4 5v5h5M4.6 10a8 8 0 1 1-.4 4M12 8v4.5l3 2',
  grid: 'M5 5h5v5H5zM14 5h5v5h-5zM5 14h5v5H5zM14 14h5v5h-5z', settings: 'M4 8h8M18 8h2M4 16h2M12 16h8M15 5.5a2.5 2.5 0 1 1 0 5a2.5 2.5 0 0 1 0-5M9 13.5a2.5 2.5 0 1 1 0 5a2.5 2.5 0 0 1 0-5',
  copy: 'M9 9h10v10H9zM15 9V5H5v10h4', edit: 'M5 19l1-4.2L16 4.8l3.2 3.2L9.2 18z', trash: 'M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7', download: 'M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14',
  external: 'M9 6h9v9M18 6L7 17', alert: 'M12 3.5a8.5 8.5 0 1 1 0 17a8.5 8.5 0 0 1 0-17M12 8v5M12 16v.2',
  note: 'M6 4h8.5L18 7.5V20H6zM9 11.5h6M9 15.5h4', file: 'M7 3.5h7l4 4v13H7zM14 3.5v4h4', program: 'M5 6h14v13.5H5zM5 10.5h14M9 3.5V7M15 3.5V7',
  task: 'M5.5 5.5h13v13h-13zM9 12.2l2.2 2.2 4-4.5',
  startup: 'M6 21V4.5h12L15.5 9l2.5 4.5H6', expert: 'M12 4a4 4 0 1 1 0 8a4 4 0 0 1 0-8M4.5 20c1-3.8 4-5.5 7.5-5.5s6.5 1.7 7.5 5.5', skill: 'M12 6.5C10 5 7.5 4.5 4.5 5v13c3-.5 5.5 0 7.5 1.5 2-1.5 4.5-2 7.5-1.5V5c-3-.5-5.5 0-7.5 1.5zM12 6.5v13',
  todo: 'M12 4.5a7.5 7.5 0 1 1 0 15a7.5 7.5 0 0 1 0-15', doing: 'M12 4.5a7.5 7.5 0 1 1 0 15a7.5 7.5 0 0 1 0-15', blocked: 'M12 4.5a7.5 7.5 0 1 1 0 15a7.5 7.5 0 0 1 0-15M8.5 12h7', done: 'M12 4.5a7.5 7.5 0 1 1 0 15a7.5 7.5 0 0 1 0-15',
};
export function icon(name) {
  const make = (tag, a) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in a) el.setAttribute(k, a[k]); return el; };
  const svg = make('svg', { viewBox: '0 0 24 24', class: `icon icon-${name}`, 'aria-hidden': 'true' });
  svg.append(make('path', { d: PATHS[name] ?? PATHS.note }));
  // Статус читается по заполнению круга, без цвета.
  if (name === 'doing') svg.append(make('path', { d: 'M12 7.5a4.5 4.5 0 0 1 0 9z', class: 'solid' }));
  if (name === 'done') svg.append(make('path', { d: 'M8.5 12.3l2.4 2.4 4.6-4.9', class: 'knock' }));
  return svg;
}
export const iconButton = (name, label, onclick, more = {}) => h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, title: label, onclick, ...more }, icon(name));

const hash = s => [...s].reduce((a, c) => (a * 31 + c.codePointAt(0)) >>> 0, 7);
export const tone = s => `tone-${hash(s) % 5}`;
export const initials = name => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => [...w][0]).join('').toUpperCase();
export const avatar = (m, small) => h('span', { class: `avatar ${tone(m.memberId)}${small ? ' small' : ''}`, 'aria-hidden': 'true' }, initials(m.displayName));

const plurals = new Intl.PluralRules('ru');
export const plural = (n, one, few, many) => `${n} ${{ one, few }[plurals.select(n)] ?? many}`;
const localDay = v => { const [y, m, d] = v.split('-').map(Number); return new Date(y, m - 1, d); };
export function day(v) {
  const d = v.length === 10 ? localDay(v) : new Date(v);
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) }).replace(' г.', '');
}
export const isPast = v => localDay(v) < new Date(new Date().toDateString());
export function moment(v) {
  const d = new Date(v), time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }), days = Math.round((new Date(new Date().toDateString()) - new Date(d.toDateString())) / 86_400_000);
  return `${days === 0 ? 'сегодня' : days === 1 ? 'вчера' : day(v)}, ${time}`;
}
export const size = n => n < 1024 ? `${n} Б` : n < 1_048_576 ? `${Math.round(n / 1024)} КБ` : `${(n / 1_048_576).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} МБ`;
export const safeUrl = v => { try { const u = new URL(v); return ['http:', 'https:', 'mailto:'].includes(u.protocol) ? u.href : null; } catch { return null; } };
export const outLink = (url, text) => safeUrl(url) ? h('a', { href: safeUrl(url), target: '_blank', rel: 'noopener noreferrer' }, text) : text;

// ---------- Markdown: только узлы из списка ниже, HTML остаётся текстом ----------
const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|\*([^*\s][^*]*)\*|\[([^\]]{1,300})\]\(([^)\s]{1,2000})\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?»"])/g;
function inline(text) {
  const out = []; let at = 0;
  for (const m of text.matchAll(INLINE)) {
    out.push(text.slice(at, m.index)); at = m.index + m[0].length;
    out.push(m[1] ? h('code', {}, m[1]) : m[2] ? h('strong', {}, inline(m[2])) : m[3] ? h('em', {}, inline(m[3])) : m[4] ? outLink(m[5], m[4]) : outLink(m[6], m[6]));
  }
  return [...out, text.slice(at)];
}
export function markdown(source) {
  const root = h('div', { class: 'prose' }), lines = String(source).replace(/\r/g, '').split('\n');
  const block = /^(#{1,6} |[-*] |\d+[.)] |> |```)/;
  for (let i = 0; i < lines.length;) {
    const line = lines[i], head = /^(#{1,6}) (.*)/.exec(line);
    const take = (re) => { const got = []; while (i < lines.length && re.test(lines[i])) got.push(lines[i++].replace(re, '')); return got; };
    if (!line.trim()) i++;
    else if (head) { root.append(h(head[1].length === 1 ? 'h3' : 'h4', {}, inline(head[2]))); i++; }
    else if (line.startsWith('```')) { const code = []; for (i++; i < lines.length && !lines[i].startsWith('```'); i++) code.push(lines[i]); i++; root.append(h('pre', {}, h('code', {}, code.join('\n')))); }
    else if (/^[-*] /.test(line)) root.append(h('ul', {}, take(/^[-*] /).map(t => h('li', {}, inline(t)))));
    else if (/^\d+[.)] /.test(line)) root.append(h('ol', {}, take(/^\d+[.)] /).map(t => h('li', {}, inline(t)))));
    else if (line.startsWith('> ')) root.append(h('blockquote', {}, inline(take(/^> /).join(' '))));
    else { const p = [lines[i++]]; while (i < lines.length && lines[i].trim() && !block.test(lines[i])) p.push(lines[i++]); root.append(h('p', {}, inline(p.join(' ')))); }
  }
  return root;
}

// ---------- API ----------
export class ApiError extends Error { constructor(status, e) { super(e.message); this.status = status; this.code = e.code; this.details = e.details ?? {}; } }
export async function api(method, path, body) {
  let r, data;
  try {
    r = await fetch(path.startsWith('/oauth') ? path : `/api/v1${path}`, { method, signal: AbortSignal.timeout(20_000), headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    data = await r.json();
  } catch { throw new ApiError(0, { code: 'NETWORK', message: 'Нет связи с сервером. Проверьте интернет и повторите.' }); }
  if (!r.ok) throw new ApiError(r.status, data.error);
  return data;
}
export const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
export async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; } // без https буфер недоступен: текст остаётся выделенным в поле
}

// ---------- Обратная связь ----------
export function toast(text) {
  const box = document.getElementById('toast');
  box.textContent = text; box.classList.add('shown');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => box.classList.remove('shown'), 4000);
}
/** Пока действие идёт, повторное нажатие не срабатывает, а фокус остаётся на кнопке. */
export async function busy(button, run, onError = e => toast(e.message)) {
  if (button.getAttribute('aria-busy') === 'true') return;
  button.setAttribute('aria-busy', 'true');
  try { return await run(); } catch (e) { if (!e.code) console.error(e); if (e.code !== 'GONE') onError(e); } finally { button.removeAttribute('aria-busy'); }
}
export const skeleton = (n = 5, kind = 'row') => h('div', { class: `skeleton ${kind}`, role: 'status', 'aria-label': 'Загрузка' }, Array.from({ length: n }, () => h('i')));
export const notice = (title, text, ...actions) => h('div', { class: 'notice' }, h('h2', {}, title), text && h('p', {}, text), actions);
export const failure = (e, retry) => h('div', { class: 'notice', role: 'alert' }, h('h2', {}, 'Не получилось загрузить'), h('p', {}, e.message), h('button', { type: 'button', class: 'btn', onclick: retry }, 'Повторить'));
