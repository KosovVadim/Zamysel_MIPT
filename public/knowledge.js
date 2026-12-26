import { h } from '/ui.js';

// Начальная раскладка детерминирована. После неё координаты меняются только при перетаскивании.
function layout(nodes, edges, focus) {
  const ordered = [...nodes].sort((a, b) => (b === focus) - (a === focus) || b.degree - a.degree);
  for (const [i, node] of ordered.entries()) {
    const radius = 145 * Math.sqrt(i);
    node.x = radius * Math.cos(i * 2.4);
    node.y = radius * Math.sin(i * 2.4);
  }
  // Для больших проектов сохраняем исходное размещение и не блокируем интерфейс попарным расчётом.
  if (nodes.length > 300) return;
  for (let round = 0; round < 85; round++) {
    for (const n of nodes) {
      n.dx = -n.x * .005;
      n.dy = -n.y * .005;
    }
    for (const { from, to, inferred } of edges) {
      const dx = to.x - from.x, dy = to.y - from.y;
      const distance = Math.hypot(dx, dy) || 1;
      const factor = (distance - 175) / distance * (inferred ? .012 : .038);
      from.dx += dx * factor;
      from.dy += dy * factor;
      to.dx -= dx * factor;
      to.dy -= dy * factor;
    }
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      for (let j = 0; j < i; j++) {
        const b = nodes[j], dx = a.x - b.x, dy = a.y - b.y;
        const distance = Math.hypot(dx, dy) || 1;
        const force = Math.min(20, 27000 / (distance * distance));
        a.dx += dx / distance * force;
        a.dy += dy / distance * force;
        b.dx -= dx / distance * force;
        b.dy -= dy / distance * force;
        // Заголовки под узлами занимают больше места по горизонтали.
        if (Math.abs(dx) < 180 && Math.abs(dy) < 95) {
          const push = (95 - Math.abs(dy)) * .22 * (dy < 0 ? -1 : 1);
          a.dy += push;
          b.dy -= push;
        }
      }
    }
    for (const n of nodes) {
      if (n !== focus) {
        n.x += Math.max(-28, Math.min(28, n.dx));
        n.y += Math.max(-28, Math.min(28, n.dy));
      }
    }
  }
}

const labels = {
  routed_to: 'Назначенная нода', context: 'Материалы', about: 'Касается', mentions: 'Упоминает',
  applies_to: 'Участвует в программе', advised_by: 'Эксперт', source: 'Источник ответа', shared: 'Общий контекст',
};
const types = { node: 'Нода', task: 'Задача', note: 'Заметка', shared_context: 'Общий контекст', file: 'Файл' };

function model(items) {
  const nodes = items.map(item => ({ ...item, degree: 0, neighbors: new Set() }));
  const byId = new Map(nodes.map(n => [n.id, n]));
  const edges = [];
  function connect(from, to, relation, inferred = false) {
    if (!to || from === to) return;
    edges.push({ from, to, relation, inferred });
    from.neighbors.add(to);
    to.neighbors.add(from);
  }
  const shared = nodes.filter(n => n.type === 'shared_context');
  for (const n of nodes) {
    for (const link of n.links) connect(n, byId.get(link.toId), link.relation);
    for (const id of n.sources) connect(n, byId.get(id), 'source', true);
    if (n.type === 'node') {
      for (const material of shared) if (!n.neighbors.has(material)) connect(n, material, 'shared', true);
    }
  }
  for (const n of nodes) n.degree = n.neighbors.size;
  return { nodes, byId, edges };
}
// Общая поверхность для проекта и чата. В чат по ключу передаются только доступные ему карточки.
export function knowledgeGraph({ items, initialId, open, typeLabel = type => types[type] ?? type }) {
  const { nodes, byId, edges } = model(items);
  if (!nodes.length) return { root: h('p', {}, 'Создайте первый объект проекта'), destroy() {} };
  const canvas = h('canvas', { 'aria-hidden': 'true' });
  const stage = h('div', { class: 'graph-stage', role: 'group', 'aria-label': 'Узлы и связи' }, canvas);
  const ctx = canvas.getContext('2d');
  const title = h('div', { class: 'graph-hint', role: 'status' });
  const select = h('select', { class: 'knowledge-select', 'aria-label': 'Объект графа' },
    h('option', { value: '' }, 'Весь проект'),
    nodes.map(n => h('option', { value: n.id }, typeLabel(n.type) + ' · ' + n.title)));
  const scaleLabel = h('output', { 'aria-label': 'Масштаб' });
  const button = (label, text, onclick) => h('button', { type: 'button', title: label, 'aria-label': label, onclick }, text);
  const controls = h('div', { class: 'graph-controls' },
    button('Уменьшить', '−', () => zoom(1 / 1.3)), scaleLabel,
    button('Приблизить', '+', () => zoom(1.3)),
    button('Вместить граф', 'Вместить', () => fit()));
  const legend = h('div', { class: 'graph-legend' },
    [...new Set(nodes.map(n => n.type))].map(type => h('span', { class: 'graph-type', 'data-type': type }, typeLabel(type))),
    h('span', { class: 'graph-dash' }, 'Источник или общий контекст'));
  const root = h('div', { class: 'knowledge' }, h('div', { class: 'graph-toolbar' }, select, controls), stage, title, legend);
  let focus, hovered, visible = nodes, connections = edges;
  let width = 0, height = 0, x = 0, y = 0, scale = 1, frame;
  let stretchX = 1, stretchY = 1;
  const screenX = n => x + n.x * scale * stretchX;
  const screenY = n => y + n.y * scale * stretchY;
  const pointers = new Map();
  const positions = new Map();

  function highlight(node) {
    hovered = node;
    if (node) {
      const relations = new Set(connections.filter(e => e.to === node || e.from === node).map(e => labels[e.relation] ?? e.relation));
      title.textContent = node.title + (relations.size ? ' · ' + [...relations].join(', ') : '');
    } else {
      title.textContent = 'Перетащите узел или поле. Нажмите на узел, чтобы открыть карточку.';
    }
    render();
  }

  for (const n of nodes) {
    const label = h('span', {}, n.title);
    n.button = h('button', {
      class: 'graph-node', type: 'button', 'data-type': n.type,
      'aria-label': typeLabel(n.type) + ' · ' + n.title,
      onpointerenter: () => highlight(n), onpointerleave: () => highlight(null),
      onfocus: () => highlight(n), onblur: () => highlight(null),
      onclick: event => { if (!event.detail) open(n.id); },
    }, h('i', { 'aria-hidden': 'true' }), label);
    n.button.style.setProperty('--diameter', Math.min(38, 15 + n.degree * 2) + 'px');
    stage.append(n.button);
  }

  function placeLabels() {
    // Сначала оставляем подписи центральных узлов. Остальные появляются при увеличении.
    const occupied = [];
    const labelWidth = width < 600 ? 114 : 150;
    const onScreen = visible.filter(n => screenX(n) >= 0 && screenX(n) <= width && screenY(n) >= 0 && screenY(n) <= height);
    if (onScreen.length > 300) {
      for (const n of onScreen) n.button.classList.toggle('hide-label', n !== hovered && n !== focus);
      return;
    }
    const ordered = [...onScreen].sort((a, b) => b.degree - a.degree);
    for (const n of ordered) {
      const px = screenX(n), py = screenY(n);
      const left = Math.max(0, Math.min(width - labelWidth, px - labelWidth / 2));
      n.button.style.setProperty('--label-offset', (left - px) + 'px');
      const label = { left, right: left + labelWidth, top: py + 23, bottom: py + 57 };
      const overlaps = occupied.some(r => r.left < label.right && r.right > label.left && r.top < label.bottom && r.bottom > label.top);
      const touchesNode = onScreen.some(other => other !== n && screenX(other) > label.left - 12 && screenX(other) < label.right + 12 &&
        screenY(other) > label.top - 13 && screenY(other) < label.bottom + 13);
      const show = !touchesNode && (n === hovered || !overlaps) && label.bottom <= height;
      n.button.classList.toggle('hide-label', !show);
      if (show) occupied.push(label);
    }
  }
  function render() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      ctx.clearRect(0, 0, width, height);
      for (const edge of connections) {
        const { from, to, inferred } = edge;
        const active = !hovered || hovered === from || hovered === to;
        ctx.strokeStyle = active ? (inferred ? '#7a938f' : '#8291a8') : '#313844';
        ctx.lineWidth = active && hovered ? 2 : 1;
        ctx.setLineDash(inferred ? [4, 5] : []);
        ctx.beginPath();
        ctx.moveTo(screenX(from), screenY(from));
        ctx.lineTo(screenX(to), screenY(to));
        ctx.stroke();
      }
      for (const n of visible) {
        const px = screenX(n), py = screenY(n);
        n.button.style.transform = 'translate(' + px + 'px,' + py + 'px) translate(-50%,-50%)';
        n.button.classList.toggle('dim', !!hovered && hovered !== n && !hovered.neighbors.has(n));
        n.button.classList.toggle('active', n === hovered || n === focus);
        n.button.classList.toggle('compact-node', scale < .5);
      }
      placeLabels();
      scaleLabel.textContent = Math.round(scale * 100) + '%';
    });
  }

  function fit() {
    if (!width || !height) return;
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const n of visible) {
      left = Math.min(left, n.x);
      right = Math.max(right, n.x);
      top = Math.min(top, n.y);
      bottom = Math.max(bottom, n.y);
    }
    const horizontal = (width - (width < 600 ? 100 : 150)) / Math.max(1, right - left);
    const vertical = (height - 110) / Math.max(1, bottom - top);
    scale = Math.max(.02, Math.min(1.25, horizontal, vertical));
    stretchX = Math.min(2.4, horizontal / scale);
    stretchY = Math.min(2.4, vertical / scale);
    x = (width - scale * stretchX * (left + right)) / 2;
    y = (height - scale * stretchY * (top + bottom)) / 2 - 12;
    render();
  }

  function zoom(factor, px = width / 2, py = height / 2) {
    const next = Math.max(.02, Math.min(4, scale * factor));
    x = px + (x - px) * next / scale;
    y = py + (y - py) * next / scale;
    scale = next;
    render();
  }

  function choose(id) {
    if (positions.size) positions.set(focus?.id ?? '', visible.map(n => [n.x, n.y]));
    focus = byId.get(id);
    select.value = focus?.id ?? '';
    visible = focus ? nodes.filter(n => n === focus || focus.neighbors.has(n)) : nodes;
    const shown = new Set(visible);
    for (const n of nodes) n.button.hidden = !shown.has(n);
    connections = edges.filter(e => shown.has(e.from) && shown.has(e.to));
    const saved = positions.get(select.value);
    if (saved) {
      visible.forEach((n, i) => { [n.x, n.y] = saved[i]; });
    } else {
      layout(visible, connections, focus);
      positions.set(select.value, visible.map(n => [n.x, n.y]));
    }
    highlight(null);
    fit();
  }

  select.onchange = () => choose(select.value);
  choose(initialId);
  const resize = new ResizeObserver(() => {
    width = stage.clientWidth;
    height = stage.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    fit();
  });
  resize.observe(stage);

  const local = event => {
    const rect = stage.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  stage.addEventListener('wheel', event => {
    event.preventDefault();
    const point = local(event);
    zoom(Math.exp(-Math.max(-160, Math.min(160, event.deltaY)) * .004), point.x, point.y);
  }, { passive: false });
  stage.onpointerdown = event => {
    if (event.button !== 0 || pointers.size >= 2) return;
    const node = visible.find(n => n.button === event.target.closest('.graph-node'));
    const point = local(event);
    pointers.set(event.pointerId, { ...point, start: point, node, dragged: false });
    stage.setPointerCapture(event.pointerId);
    if (pointers.size === 2) for (const pointer of pointers.values()) pointer.dragged = true;
  };
  stage.onpointermove = event => {
    const pointer = pointers.get(event.pointerId);
    if (!pointer) return;
    const point = local(event);
    if (!pointer.dragged && Math.hypot(point.x - pointer.start.x, point.y - pointer.start.y) < 5) return;
    pointer.dragged = true;
    const dx = point.x - pointer.x, dy = point.y - pointer.y;
    if (pointers.size === 2) {
      const other = [...pointers.values()].find(p => p !== pointer);
      const old = Math.hypot(pointer.x - other.x, pointer.y - other.y);
      const distance = Math.hypot(point.x - other.x, point.y - other.y);
      x += dx / 2;
      y += dy / 2;
      if (old > 1) zoom(distance / old, (point.x + other.x) / 2, (point.y + other.y) / 2);
    } else if (pointer.node) {
      pointer.node.x += dx / (scale * stretchX);
      pointer.node.y += dy / (scale * stretchY);
    } else {
      x += dx;
      y += dy;
    }
    Object.assign(pointer, point);
    render();
  };
  stage.onpointerup = event => {
    const pointer = pointers.get(event.pointerId);
    pointers.delete(event.pointerId);
    if (pointer?.node && !pointer.dragged) open(pointer.node.id);
  };
  stage.onlostpointercapture = event => pointers.delete(event.pointerId);
  return { root, destroy() { resize.disconnect(); cancelAnimationFrame(frame); } };
}
// Источники RAG записаны в результате задачи, а не в таблице рёбер.
export function readAnswer(task) {
  if (task?.status !== 'done') return;
  try {
    const report = JSON.parse(task.result);
    if (typeof report.answer === 'string' && Array.isArray(report.sources)) {
      report.sources = report.sources.filter(s => s && typeof s.title === 'string' && typeof s.body === 'string');
      return report;
    }
  } catch {
    // Старые задачи могут содержать обычный текст.
  }
}

export function evidence(report, open) {
  const { sources } = report;
  const label = Number.isInteger(report.indexed) ? 'Источники ответа · ' + sources.length + ' из ' + report.indexed : 'Источники ответа';
  const panel = h('details', { class: 'knowledge-evidence' }, h('summary', {}, label));
  for (const source of sources) {
    const score = Number.isFinite(source.cosine) ? ' · Сходство ' + source.cosine.toLocaleString('ru') : '';
    const details = h('details', {}, h('summary', {}, source.title), h('p', {}, source.body));
    if (open && source.id) details.append(h('button', { type: 'button', class: 'btn', onclick: () => open(source.id) }, 'Открыть документ'));
    panel.append(h('div', {}, details, h('small', {}, 'Версия ' + source.version + score)));
  }
  panel.append(h('p', { class: 'knowledge-answer' }, report.answer));
  return panel;
}
