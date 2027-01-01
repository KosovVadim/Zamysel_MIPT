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
  "startup": "M4.25 21.5V5.1C9.2 1 13.9 7.7 19.7 4.3V15C14 18.5 9.4 11.8 4.25 15.9",
  "skill": "M12 6C9.8 4.3 6.5 3.6 3.9 4.2Q2.3 4.5 2.3 6.4V17Q2.3 18.9 4.3 18.6Q8 18 12 20.4Q16 18 19.7 18.6Q21.7 18.9 21.7 17V6.4Q21.7 4.5 20.1 4.2C17.5 3.6 14.2 4.3 12 6V20.4",
  "node": "M8 10.5H16C19 10.5 21.3 10.3 21.3 7S19 3.5 16 3.5H8C5 3.5 2.7 3.7 2.7 7S5 10.5 8 10.5ZM8 20.5H16C19 20.5 21.3 20.3 21.3 17S19 13.5 16 13.5H8C5 13.5 2.7 13.7 2.7 17S5 20.5 8 20.5ZM6.6 7h.1M6.6 17h.1",
  "file": "M15 3.5Q14 2.6 11 2.6C5.2 2.6 4.2 3.6 4.2 10V14C4.2 20.6 5 21.4 12 21.4S19.8 20.6 19.8 14V11Q19.8 8.5 18.6 7.2ZM13.5 3V6.2Q13.5 9 16.3 9H19.4",
  "history": "M2.8 9.2A9.25 9.25 0 1 1 3.4 15.7M2.8 4.8V8Q2.8 9.5 4.3 9.5H7.4M12 6.9V11Q12 12 12.9 12.6L15.9 14.5",
  "task": "M20.9 10.3A9.1 9.1 0 1 1 16.2 3.9M8 10.8L11 13.8Q11.7 14.5 12.5 13.7L21.4 4.4",
  "grid": "M6.45 2.7C3.45 2.7 2.7 3.45 2.7 6.45S3.45 10.2 6.45 10.2S10.2 9.45 10.2 6.45S9.45 2.7 6.45 2.7ZM17.55 2.7C14.55 2.7 13.8 3.45 13.8 6.45S14.55 10.2 17.55 10.2S21.3 9.45 21.3 6.45S20.55 2.7 17.55 2.7ZM6.45 13.8C3.45 13.8 2.7 14.55 2.7 17.55S3.45 21.3 6.45 21.3S10.2 20.55 10.2 17.55S9.45 13.8 6.45 13.8ZM17.55 13.8C14.55 13.8 13.8 14.55 13.8 17.55S14.55 21.3 17.55 21.3S21.3 20.55 21.3 17.55S20.55 13.8 17.55 13.8Z",
  "graph": "M12 8.8a3.25 3.25 0 1 0 0-6.5a3.25 3.25 0 1 0 0 6.5ZM5.5 21.3a3.25 3.25 0 1 0 0-6.5a3.25 3.25 0 1 0 0 6.5ZM18.5 21.3a3.25 3.25 0 1 0 0-6.5a3.25 3.25 0 1 0 0 6.5ZM10.4 8.4L7 15M13.6 8.4L17 15M8.8 18h6.4",
  "shared_context": "M3.4 7C3.4 2 20.6 2 20.6 7S3.4 12 3.4 7V17C3.4 22.3 20.6 22.3 20.6 17V7M3.4 12C3.4 17 20.6 17 20.6 12",
  "node_template": "M12 2.9C4.1 2.9 2.9 4.1 2.9 12S4.1 21.1 12 21.1S21.1 19.9 21.1 12S19.9 2.9 12 2.9ZM3.1 9.5H20.9M10.1 9.5V21",
  "route": "M3.5 5h13a3.5 3.5 0 0 1 0 7h-9a3.5 3.5 0 0 0 0 7h12M17 15.8l2.5 2.4q.8.8 0 1.6L17 22",
  "back": "M20.5 12H3.5M11.2 4.3L4.4 11Q3.4 12 4.4 13L11.2 19.7",
  "chevron": "M6 9l5 5q1 1 2 0l5-5",
  "close": "M5.6 5.6l12.8 12.8M18.4 5.6L5.6 18.4",
  "plus": "M12 3v18M3 12h18",
  "check": "M3.8 12.2l5 5q.8.8 1.6 0L20.5 6.5",
  "search": "M10.5 18a7.5 7.5 0 1 1 0-15a7.5 7.5 0 1 1 0 15ZM16 16l5 5",
  "settings": "M12 2.4C14 2.4 14.7 3.8 16.7 4.6C19.2 5.5 20.5 6.4 20.5 9.2V14.8C20.5 17.6 19.2 18.5 16.7 19.4C14.7 20.2 14 21.6 12 21.6S9.3 20.2 7.3 19.4C4.8 18.5 3.5 17.6 3.5 14.8V9.2C3.5 6.4 4.8 5.5 7.3 4.6C9.3 3.8 10 2.4 12 2.4ZM12 15.6a3.6 3.6 0 1 0 0-7.2a3.6 3.6 0 1 0 0 7.2Z",
  "copy": "M14.4 7.8C8.6 7.8 7.8 8.6 7.8 14.4S8.6 21 14.4 21S21 20.2 21 14.4S20.2 7.8 14.4 7.8ZM4.5 15.5C3.1 14.8 3 13 3 9.6C3 3.8 3.8 3 9.6 3C13 3 14.8 3.1 15.5 4.5",
  "edit": "M4.2 14.9L15.3 3.8C18 .9 23 5.9 20.2 8.7L9.1 19.8Q8.6 20.3 7.6 20.5L4.1 21.1Q2.6 21.4 2.9 19.9L3.5 16.4Q3.7 15.4 4.2 14.9ZM13.7 5.5l4.8 4.8",
  "trash": "M3 6H21M8.7 5.9Q8.7 2.4 12 2.4T15.3 5.9M5 6.5L5.65 16.6C5.9 20.8 7.3 21.4 12 21.4S18.1 20.8 18.35 16.6L19 6.5M10 10.4v6M14 10.4v6",
  "download": "M12 2.8V15M7.4 10.8L11 14.4Q12 15.4 13 14.4L16.6 10.8M3 15.6C3 20.2 4.7 20.6 12 20.6S21 20.2 21 15.6",
  "external": "M5.1 18.9L18.7 5.3M8.7 5H16Q19 5 19 8V15.3",
  "alert": "M12 2.8a9.2 9.2 0 1 0 0 18.4a9.2 9.2 0 1 0 0-18.4ZM12 7.3V12.8M12 16.5v.15",
  "program": "M12 5C4.4 5 3.1 5.5 3.1 13S4.4 21 12 21S20.9 20.5 20.9 13S19.6 5 12 5ZM3.4 10H20.6M7.6 2.4V7M16.4 2.4V7",
  "expert": "M12 11.7a4.55 4.55 0 1 0 0-9.1a4.55 4.55 0 1 0 0 9.1ZM3.6 21C4.8 13.1 19.2 13.1 20.4 21",
  "todo": "M12 3.2a8.8 8.8 0 1 0 0 17.6a8.8 8.8 0 1 0 0-17.6Z",
  "note": "M15 3.5Q14 2.6 11 2.6C5.2 2.6 4.2 3.6 4.2 10V14C4.2 20.6 5 21.4 12 21.4S19.8 20.6 19.8 14V11Q19.8 8.5 18.6 7.2ZM13.5 3V6.2Q13.5 9 16.3 9H19.4M8.5 12.5h7M8.5 16h4",
  "done": "M12 3.2a8.8 8.8 0 1 0 0 17.6a8.8 8.8 0 1 0 0-17.6Z",
  "doing": "M12 3.2a8.8 8.8 0 1 0 0 17.6a8.8 8.8 0 1 0 0-17.6Z",
  "blocked": "M12 3.2a8.8 8.8 0 1 0 0 17.6a8.8 8.8 0 1 0 0-17.6ZM8.3 12h7.4"
};
export function icon(name) {
  const make = (tag, a) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in a) el.setAttribute(k, a[k]); return el; };
  const svg = make('svg', { viewBox: '0 0 24 24', class: `icon icon-${name}`, 'aria-hidden': 'true' });
  svg.append(make('path', { d: PATHS[name] ?? PATHS.note }));
  // Статус читается по заполнению круга, без цвета.
  if (name === 'doing') svg.append(make('path', { d: 'M12 6a6 6 0 0 1 0 12z', class: 'solid' }));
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


export function appearance() {
  const select = h('select', {'aria-label':'Тема оформления','data-appearance':'',class:'appearance'},
    ...Object.entries({auto:'Как в системе',light:'Светлая',dark:'Тёмная',sage:'Шалфей'}).map(([id,title])=>new Option(title,id)));
  select.value = document.documentElement.dataset.appearance || 'auto';
  return select;
}
export async function mostPrompt(projectId) {
  const {nonce} = await mostDevice(projectId, 'issue');
  const path = location.origin + '/most/' + projectId;
  return [
    '1. Открой напрямую только первую ссылку. Покажи только восьмизначный код и дождись моего подтверждения.',
    path + '?connect=' + nonce,
    '',
    '2. Только после моего подтверждения открой напрямую вторую ссылку. Если видишь «Ожидание подтверждения», перейди по ссылке «Прочитать проект после подтверждения» на этой странице. Прочитай обзор, задачи и заметки. Кратко расскажи, над чем работает команда и что актуально сейчас.',
    path + '?project=' + nonce,
    '',
    '3. Меняй данные только по моей просьбе. Если МОСТ разрешил запись и доступен POST, следуй инструкции сервера. Иначе дай ссылку на черновик. Объедини правки в один пакет. До сохранения это черновик. Для следующего визита сохрани ссылку изменений из обзора внутри чата, не показывай её.',
    'Используй просмотр веб-страниц. Не публикуй адреса подключения и чтения и не отправляй их в поисковую строку. При ошибке сообщи этап и причину без секретов.',
    '',
    'Если чат не может открыть страницу МОСТа или получает пустой ответ, предложи подключиться через MCP. При ожидании подтверждения или истёкшем коде оставайся на МОСТе.',
    'Если Замысел уже подключён через MCP, используй его. Иначе проведи меня по одному шагу за раз с учётом моего приложения. Если нужно, уточни устройство. В Замысле можно нажать «Подключить через MCP».',
    'Для настройки составь и покажи публичный адрес сервера. Возьми из первой ссылки протокол и домен с портом, замени весь путь и параметры на /mcp (Streamable HTTP, OAuth). Вход и выдачу доступа я выполняю сам. Не проси пароли или токены. Если клиент не поддерживает MCP, скажи об этом и предложи снимок в разделе «Без веб-доступа» на странице МОСТа.',
    'После подключения проверь доступ через MCP к проекту ' + projectId + ' и выполни обзор из шага 2. Правило о правках только по моей просьбе сохраняется.'
  ].join('\n');
}
export function automationOption() {
  const input=h('input',{type:'checkbox'});
  return {input,label:h('label',{class:'mostAutomation'},input,'Разрешить агенту на 24 часа читать файлы и без подтверждения сохранять задачи, заметки, TXT, Markdown и PDF. Доступ получит любой, у кого есть ссылка подключения.')};
}
export async function mostDevice(projectId, action, code, automation=false) {
  const res = await fetch('/most/' + projectId + '/device', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, code, automation }), signal: AbortSignal.timeout(15000)
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.error.message);
  return data;
}

// One native field keeps keyboard navigation, autofill and paste working across both groups.
export function codeRow(input, code = '') {
  const digits = Array.from({length:8}, (_,i) => h('span',{},code[i]));
  const row = h('div',{class:'codeRow'}, h('div',{'aria-hidden':'true'},digits));
  if (!input) {
    row.setAttribute('aria-label',code);
    return row;
  }
  row.append(input);
  const draw = () => {
    const value=input.value;
    digits.forEach((el,i)=>{
      const digit=value[i] || '';
      if(el.textContent!==digit){
        el.textContent=digit;
        if(digit && !matchMedia('(prefers-reduced-motion: reduce)').matches)
          el.animate([
            {opacity:0,transform:'translateY(13px) scale(.9)',filter:'blur(5px)'},
            {opacity:1,transform:'translateY(-1px)',filter:'blur(.5px)',offset:.74},
            {opacity:1,transform:'none',filter:'blur(0px)'}
          ],{duration:148,easing:'cubic-bezier(.18,.7,.32,1)'});
      }
      el.classList.toggle('cursor',i===input.selectionStart && input.selectionEnd===i);
      el.classList.toggle('selected',i>=input.selectionStart && i<input.selectionEnd);
    });
  };
  input.onpaste=e=>{
    const raw=e.clipboardData?.getData('text')?.trim();
    if(raw && /^[\d\s-]+$/.test(raw)){
      e.preventDefault();
      const value=raw.replace(/\D/g,'');
      if(value.length===8) input.value=value;
      else input.setRangeText(value,input.selectionStart,input.selectionEnd,'end');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    }
  };
  input.addEventListener('input',()=>{
    const clean=input.value.replace(/\D/g,'').slice(0,8);
    if(clean!==input.value)input.value=clean;
    draw();
  });
  input.onclick=e=>{
    if(!e.detail || input.selectionStart!==input.selectionEnd)return draw();
    const index=digits.findIndex(d=>e.clientX<d.getBoundingClientRect().right);
    const pos=Math.min(index<0?8:index,input.value.length);
    input.setSelectionRange(pos,pos);
    draw();
  };
  for(const event of ['focus','keyup','select','selectionchange'])input.addEventListener(event,draw);
  draw();
  return row;
}

// Check just this grant. A different connected browser must not finish this flow.
export async function waitForAssistant(projectId, pairingId, live) {
  const deadline = Date.now() + 90000;
  while (live() && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 1800));
    if (!live()) return;
    const {state} = await mostDevice(projectId, 'status', pairingId);
    if (state !== 'waiting') return state;
  }
  return 'timeout';
}

