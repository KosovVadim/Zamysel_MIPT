const $ = selector => document.querySelector(selector);
const { nodes, edges, sources, types, scenarios } = JSON.parse($('#data').textContent);
// The serialized scenario contains copies. Use the canonical edge for source navigation.
function canonical(link) {
  return edges.find(e => e.from === link.from && e.to === link.to && e.line === link.line && e.label === link.label);
}
for (const s of scenarios) s.links = s.links.map(canonical);
const byId = new Map(nodes.map(n => [n.id, n]));
const labels = { http: 'HTTP', mcp: 'MCP', code: 'Код', table: 'Таблица', entity: 'Сущность', test: 'Тест', web: 'Интерфейс' };
const paths = {
  code: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  http: 'M3 5h18v14H3zM3 9h18M6 7h.1M9 7h.1',
  mcp: 'M5 8h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zm7 0V4H9m-1 9v2m8-2v2M1 13v2m22-2v2',
  table: 'M3 5.5C3 1 21 1 21 5.5S3 10 3 5.5v13c0 4.5 18 4.5 18 0v-13M3 12c0 4.5 18 4.5 18 0',
  entity: 'm12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5',
  test: 'm4 12 5 5L20 6', link: 'M9 15l6-6m-5-3 2-2a5.6 5.6 0 0 1 8 8l-3 3m-7 3-1 1a5.6 5.6 0 0 1-8-8l3-3',
  read: 'M5 3h10l4 4v14H5zM9 11h6m-6 4h6M14 3v5h5',
  dispatch: 'M3 4h6v6H3zM15 14h6v6h-6zM9 7h9v7m-4-4 4 4 4-4',
  create: 'M12 5v14M5 12h14M3 3h18v18H3z',
  patch: 'M6 3v5c0 6 12 3 12 10v3m-12 0v-4c0-6 12-4 12-10V3m-3 3 3-3 3 3',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0zm-2 5 6 6',
  index: 'm12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5',
  sync: 'M3 10a9 9 0 0 1 16-4l2 3m0-6v6h-6m6 5a9 9 0 0 1-16 4l-2-3m0 6v-6h6',
  graph: 'M9 2h6v5H9zM2 17h6v5H2zm14 0h6v5h-6zM12 7v5m-7 5v-5h14v5',
  arrow: 'M4 12h16m-6-6 6 6-6 6', back: 'M20 12H4m6-6-6 6 6 6', menu: 'M3 6h18M3 12h18M3 18h18',
  close: 'M5 5l14 14m0-14L5 19', open: 'M13 4h7v7m0-7L10 14m10 0v6H4V4h6',
  agent: 'M7 3H4v7l-2 2 2 2v7h3m10 0h3v-7l2-2-2-2V3h-3M9 12h.2m2.8 0h.2m2.8 0h.2',
};
const icon = (name, size = 17) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name] || paths.http}"/></svg>`;
const esc = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const badge = kind => `<span class="ico ${kind}">${icon(kind)}</span>`;
const title = id => types[id]?.label || (id === '*' ? 'Любой тип' : id);
const short = id => title(id).replace('/projects/{projectId}/', '…/').replace('MCP ', '');
const site = n => n.file + ':' + n.line;
const selected = () => byId.get(state.node);
const scenario = () => scenarios.find(s => s.id === state.mode);
const neighbors = id => edges.filter(e => e.to === id || e.from === id);
const other = (e, id) => e.to === id ? e.from : e.to;
const unique = values => [...new Set(values)];
let state, links, rows;
$('#find').insertAdjacentHTML('afterbegin', icon('search'));
$('#find').setAttribute('aria-label', 'Поиск по коду');
$('#agent').insertAdjacentHTML('afterbegin', icon('agent'));
$('#menu').innerHTML = icon('menu', 20);

function navigate(mode, node, edge, show = true) {
  const params = new URLSearchParams({ mode, node });
  if (edge) params.set('edge', edges.indexOf(edge));
  history.pushState(null, '', '#' + params);
  render(show);
}
function pick(id, edge, show) {
  const mode = scenario() && rows.flat().includes(id) ? state.mode : 'focus';
  navigate(mode, id, edge, show);
}

function navigation() {
  const item = (id, name, symbol, attr, extra = '') =>
    `<button data-${attr}="${esc(id)}" class="${id === (attr === 'scenario' ? state.mode : state.node) ? 'active' : ''}">${icon(symbol, 16)}${esc(name)}${extra}</button>`;
  const files = unique(nodes.map(n => n.file)).sort();
  const expanded = [...document.querySelectorAll('nav details[open]')].map(d => d.dataset.file);
  $('nav').innerHTML = '<h2>Сценарии</h2>' +
    scenarios.map(s => item(s.id, s.title, s.id, 'scenario')).join('') +
    '<hr><h2>Сущности ОСП</h2>' + Object.keys(types).map(id =>
      item(id, title(id), 'entity', 'node', `<span class="count">${id}</span>`)).join('') +
    '<hr><h2>Исходники</h2>' + files.map(file =>
      `<details data-file="${esc(file)}" ${expanded.includes(file) ? 'open' : ''}><summary>${esc(file)}</summary>` +
      nodes.filter(n => n.file === file).map(n => `<button data-node="${esc(n.id)}">${esc(n.id)}</button>`).join('') + '</details>').join('');
}

function graph() {
  const s = scenario(), id = state.node;
  links = s?.links || neighbors(id).filter(e => e.from !== e.to);
  const incoming = unique(links.filter(e => e.to === id).map(e => e.from));
  const outgoing = unique(links.filter(e => e.from === id).map(e => e.to));
  rows = s?.rows || [incoming, [id], outgoing].filter(r => r.length);
  const large = rows.some(row => row.length > 3);
  $('#heading').innerHTML = (s ? '' : `<button data-back>${icon('back', 14)} К сценариям</button>`) +
    `<h1>${esc(s?.title || title(id))}</h1><p>${esc(s?.summary || (links.length ? 'Прямые связи выбранного узла. Выберите соседа, чтобы продолжить путь.' : 'Узел без прямых связей в статической карте.'))}</p>`;
  if (s?.relation) {
    const rule = canonical(s.relation);
    $('#heading p').innerHTML = `<button data-edge="${edges.indexOf(rule)}" title="Открыть правило в схеме">${esc(title(rule.from))} → ${esc(rule.label)} → ${esc(title(rule.to))}</button> ${esc(s.summary)}`;
  }
  $('#cards').innerHTML = rows.map(row => {
    const group = large && !row.includes(id) ? (row === incoming ? 'Входящие ↓' : '↓ Исходящие') : '';
    return (group ? `<h2>${group}</h2>` : '') + `<div class="row${large ? ' many' : ''}">` + row.map(key => {
      const n = byId.get(key);
      const text = n.kind === 'entity' ? key : n.kind === 'mcp' ? 'Инструмент MCP' : site(n).split('/').pop();
      return `<button class="node ${n.kind} ${id === key ? 'selected' : ''}" aria-pressed="${id === key}" data-node="${esc(key)}" title="${esc(key)}">${badge(n.kind)}<span><b>${esc(short(key))}</b><small>${esc(text)}</small></span></button>`;
    }).join('') + '</div>';
  }).join('');
  $('#legend').innerHTML = unique(rows.flat().map(key => byId.get(key).kind)).map(k => `<span class="${k}"><i></i>${labels[k]}</span>`).join('') +
    `<span style="margin-left:auto">${icon('arrow', 15)} ${s ? 'Прямая зависимость' : 'Направление связи'}</span>`;
  draw();
}

function draw() {
  const svg = $('#wires');
  svg.innerHTML = '';
  if (!state || rows.some(r => r.length > 3)) return;
  const cards = [...document.querySelectorAll('.node')];
  const base = svg.getBoundingClientRect();
  const colors = ['#93a4b1', '#07806a'];
  svg.innerHTML = colors.map((color, i) => `<marker id="arrow${i}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1 1L7 4L1 7" stroke="${color}" stroke-width="1.25" fill="none"/></marker>`).join('');
  const pair = e => e.from + '→' + e.to;
  const drawn = new Set();
  for (const edge of links) {
    if (drawn.has(pair(edge))) continue;
    drawn.add(pair(edge));
    const find = (key, last) => cards.filter(c => c.dataset.node === key).at(last ? -1 : 0).getBoundingClientRect();
    const a = find(edge.from), b = find(edge.to, true);
    const x = a.left + a.width / 2 - base.left, y = a.bottom - base.top;
    const u = b.left + b.width / 2 - base.left, v = b.top - base.top - 3;
    const mid = (y + v) / 2;
    const active = Number(edge.from === state.node || edge.to === state.node);
    const label = unique(links.filter(l => pair(l) === pair(edge) && l.kind !== 'call').map(l => l.label)).join(' · ');
    const d = `M${x},${y} C${x},${mid + 7} ${u},${mid - 7} ${u},${v}`;
    const color = colors[active];
    svg.insertAdjacentHTML('beforeend', `<path d="${d}" stroke="${color}" stroke-width="${active ? 2 : 1.5}" fill="none" marker-end="url(#arrow${active})"/>` +
      `<path d="${d}" stroke="transparent" stroke-width="16" fill="none" data-edge="${edges.indexOf(edge)}" style="cursor:pointer"><title>${esc(edge.label + ' · ' + site(edge))}</title></path>` +
      (label ? `<text x="${(x + u) / 2}" y="${mid + 3}" font-size="10.5" font-family="monospace" text-anchor="middle" fill="#435e68" stroke="#f7f9fa" stroke-width="5" paint-order="stroke" pointer-events="none">${esc(label)}</text>` : ''));
  }
}

function codeLines(at, full = false) {
  const { file, line } = at;
  const code = sources[file];
  const start = full ? 0 : Math.max(0, line - 4);
  const lines = full ? code : code.slice(start, line + 3);
  const indent = Math.min(...lines.filter(s => s.trim()).map(s => s.search(/\S/)));
  const html = lines.map((s, i) => {
    const num = start + i + 1;
    const text = esc(s.slice(indent)).replace(/('[^']*')|\b(if|else|function|await|async|const|return|throw|new|for|of|this)\b/g,
      (word, str) => str ? '<i>' + word + '</i>' : '<b>' + word + '</b>');
    return `<span class="${num === line ? 'hl' : ''}"><em>${num}</em>${text}</span>`;
  }).join('');
  return html;
}
function excerpt(at) {
  const { file, line } = at;
  const url = new URL('../../' + file, location.href);
  const editor = location.protocol === 'file:' ? `<a title="Открыть в VS Code" aria-label="Открыть в VS Code" href="vscode://file${url.pathname}:${line}">${icon('open', 15)}</a>` : '';
  return `<div class="source"><div class="line">${icon('code', 16)}<button data-source="${esc(file)}" data-line="${line}" title="Открыть файл целиком">${esc(site(at))}</button>${editor}</div><pre tabindex="0">${codeLines(at)}</pre></div>`;
}

function inspect() {
  const n = selected(), id = n.id, s = scenario();
  const at = state.edge || s?.links.find(e => e.from === id && e.to === 'Graph.#validateLinks') || s?.links.find(e => e.from === id) || n;
  const group = (heading, keys) => keys.length ? `<h2>${heading}</h2><div class="tags">` +
    keys.map(key => `<button data-node="${esc(key)}">${esc(title(key))}</button>`).join('') + '</div>' : '';
  function list(heading, items) {
    if (!items.length) return '';
    return `<h2>${heading} · ${items.length}</h2>` + items.map(e => {
      const key = other(e, id);
      return `<button class="rel" data-edge="${edges.indexOf(e)}">${badge(byId.get(key).kind)}<span>${esc(title(key))}<small>${esc(e.label)} · ${esc(site(e))}</small></span>${icon('arrow', 14)}</button>`;
    }).join('');
  }
  const adjacent = (s ? s.links : neighbors(id)).filter(e => e.from === id || e.to === id);
  const related = scenarios.filter(sc => [...sc.related, ...sc.rows.flat(), ...sc.tests].includes(id));
  $('aside').innerHTML = `<div class="meta"><h2>${labels[n.kind]}</h2>${esc(site(n))}<button id="close" aria-label="Закрыть детали">${icon('close')}</button></div>
    <div class="line">${badge(n.kind)}<h3>${esc(title(id))}</h3></div>` +
    (n.description ? `<p>${esc(n.description)}</p>` : '') +
    (state.edge ? `<p>Переход <b>${esc(state.edge.from)} → ${esc(state.edge.to)}</b></p>` : '') +
    excerpt(at) +
    (s ? `<button class="action" data-focus>${icon('graph')} Все связи узла · ${neighbors(id).length}</button>` : '') +
    (state.edge ? '<button class="action" data-definition>К определению</button>' : '') +
    (types[id] ? '<h2>Поля</h2><div class="tags">' + Object.keys(types[id].fields).map(k => '<span>' + esc(k) + '</span>').join('') + '</div>' : '') +
    list('Входящие', adjacent.filter(e => e.to === id)) + list('Исходящие', adjacent.filter(e => e.from === id)) +
    (s ? group('По сценарию', s.related) + group('Проверки', s.tests) :
      related.length ? '<h2>Сценарии</h2>' + related.map(sc => `<button class="rel" data-scenario="${sc.id}">${icon(sc.id)}${sc.title}</button>`).join('') : '');
  $('aside').scrollTop = 0;
}

function render(show = false) {
  const params = new URLSearchParams(location.hash.slice(1));
  const mode = params.get('mode'), s = scenarios.find(sc => sc.id === mode);
  const node = params.get('node'), edge = params.has('edge') ? edges[Number(params.get('edge'))] : null;
  const valid = byId.has(node) && (mode === 'focus' || s?.rows.flat().includes(node));
  const prev = state;
  state = valid ? { mode, node, edge: edge && [edge.from, edge.to].includes(node) ? edge : null } : { mode: scenarios[0].id, node: scenarios[0].focus };
  $('nav').classList.remove('open');
  $('aside').classList.toggle('open', show);
  graph(); navigation(); inspect();
  if (prev?.mode !== state.mode || !scenario()) $('#canvas').scrollTop = 0;
  if (!scenario()) $('.node.selected').scrollIntoView({ block: 'nearest' });
}
document.addEventListener('click', event => {
  const el = event.target.closest('button,[data-edge]');
  if (!el) return;
  const data = el.dataset;
  if (el.closest('#results')) $('#search').close();
  if (data.source) {
    const at = { file: data.source, line: Number(data.line) };
    $('#file strong').textContent = site(at);
    $('#file pre').innerHTML = codeLines(at, true);
    $('#file').showModal();
    $('#file .hl').scrollIntoView({ block: 'center' });
  } else if (data.scenario) {
    const s = scenarios.find(sc => sc.id === data.scenario);
    navigate(s.id, s.focus, null, false);
  } else if (data.node) pick(data.node, null, !el.closest('nav'));
  else if (data.edge != null) {
    const edge = edges[Number(data.edge)];
    pick(el.closest('aside') ? other(edge, state.node) : edge.from, edge);
  } else if ('focus' in data) navigate('focus', state.node, null, false);
  else if ('definition' in data) navigate('focus', state.node);
  else if ('back' in data) navigate(scenarios[0].id, scenarios[0].focus, null, false);
  else if (el.id === 'close') $('aside').classList.remove('open');
  else if (el.id === 'menu') $('nav').classList.toggle('open');
});
function search() {
  const q = $('#search input').value.trim().toLowerCase();
  const matches = text => text.toLowerCase().includes(q);
  const found = scenarios.filter(s => matches(s.title + ' ' + s.id));
  const results = nodes.filter(n => matches([n.id, title(n.id), n.file, n.description, ...edges.filter(e => e.from === n.id && e.kind === 'relation').map(e => e.label)].join(' ')));
  $('#results').innerHTML = found.map(s => `<button data-scenario="${s.id}">${icon(s.id)}${s.title}<small>Сценарий</small></button>`).join('') +
    results.map(n => `<button data-node="${esc(n.id)}">${badge(n.kind)}${esc(title(n.id))}<small>${esc(site(n))}</small></button>`).join('') ||
    '<p>Совпадений нет. Попробуйте имя функции или файла.</p>';
}
$('#find').onclick = () => { $('#search input').value = ''; search(); $('#search').showModal(); $('#search input').focus(); };
$('#search input').oninput = search;
$('#search form').onsubmit = e => { if (!e.submitter || e.target.querySelector('input') === document.activeElement) { e.preventDefault(); $('#results button')?.click(); } };
$('#agent').onclick = () => {
  const s = scenario(), node = selected(), context = s?.links || neighbors(node.id);
  const ids = unique([node.id, ...context.flatMap(e => [e.from, e.to]), ...s?.related || [], ...s?.tests || []]);
  const related = scenarios.filter(sc => [...sc.rows.flat(), ...sc.related, ...sc.tests].includes(node.id)).map(sc => sc.id);
  const data = { focus: node.id, scenario: s, selectedEdge: state.edge, related, nodes: ids.map(id => byId.get(id)), edges: s ? undefined : context };
  $('#export textarea').value = JSON.stringify(data, null, 2);
  $('#copy').textContent = 'Скопировать';
  $('#export').showModal();
};
$('#copy').onclick = async () => {
  const field = $('#export textarea');
  try { await navigator.clipboard.writeText(field.value); $('#copy').textContent = 'Скопировано'; }
  catch { field.select(); $('#copy').textContent = document.execCommand('copy') ? 'Скопировано' : 'Нажмите Ctrl+C'; }
};
$('#download').onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([$('#export textarea').value], { type: 'application/json' }));
  link.download = 'ebd-context.json'; link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};
addEventListener('keydown', e => {
  if ($('dialog[open]')) return;
  if (e.key === '/') { e.preventDefault(); $('#find').click(); }
  if (e.key === 'Escape') { $('nav').classList.remove('open'); $('aside').classList.remove('open'); }
});
addEventListener('popstate', () => render());
new ResizeObserver(draw).observe($('#stage'));
document.fonts.ready.then(draw);
render();
