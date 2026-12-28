import { h, icon, plural } from '/ui.js';

// Начальная раскладка детерминирована. После неё координаты меняет только пользователь.
function layout(nodes, edges, focus) {
  const ordered = [...nodes].sort((a, b) => (b === focus) - (a === focus) || b.degree - a.degree || a.id.localeCompare(b.id));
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
const types = {
  node: 'Нода', task: 'Задача', note: 'Заметка', shared_context: 'Общий контекст', file: 'Файл',
  node_template: 'Шаблон ноды', expert: 'Эксперт', program: 'Программа', startup: 'Стартап', skill: 'Навык',
};
const normalize = text => text.toLowerCase().replaceAll('ё', 'е');
const relationLabel = name => Object.hasOwn(labels, name) ? labels[name] : name;

function model(items) {
  const nodes = items.map(({ id, type, title }) => ({ id, type, title, name: normalize(title), neighbors: new Set() }));
  const byId = new Map(nodes.map(n => [n.id, n]));
  const edges = [];
  function connect(from, to, relation, inferred = false) {
    if (!to || from === to) return;
    edges.push({ from, to, relation, inferred });
    from.neighbors.add(to);
    to.neighbors.add(from);
  }
  for (const item of items) {
    const n = byId.get(item.id);
    for (const link of item.links ?? []) connect(n, byId.get(link.toId), link.relation);
    // В одном ответе может быть несколько фрагментов одного документа.
    for (const id of new Set(item.sources)) connect(n, byId.get(id), 'source', true);
  }
  const shared = nodes.filter(n => n.type === 'shared_context');
  for (const n of nodes) {
    if (n.type !== 'node') continue;
    for (const material of shared) if (!n.neighbors.has(material)) connect(n, material, 'shared', true);
  }
  for (const n of nodes) n.degree = n.neighbors.size;
  return { nodes, byId, edges };
}

// Сохраняем только ручные смещения, отдельно для каждого центра и глубины.
// Вкладка без доступа к хранилищу и гостевой чат работают с временной раскладкой.
function movedNodes(storageKey, byId) {
  const key = storageKey && 'zamysel.graph.1:' + storageKey;
  const moves = new Map();
  if (key) {
    try {
      for (const [view, id, x, y] of JSON.parse(sessionStorage.getItem(key) || '[]').slice(-200)) {
        if (typeof view !== 'string' || !byId.has(id) || ![x, y].every(n => Number.isFinite(n) && Math.abs(n) < 1e6)) continue;
        moves.set(view + ':' + id, [view, id, x, y]);
      }
    } catch { /* Хранилище отключено или данные повреждены. */ }
  }
  function save() {
    if (!key) return;
    try {
      if (moves.size) sessionStorage.setItem(key, JSON.stringify([...moves.values()]));
      else sessionStorage.removeItem(key);
    } catch { /* Вкладка в приватном режиме. */ }
  }
  return {
    apply(view, nodes) {
      let changed = false;
      for (const n of nodes) {
        const move = moves.get(view + ':' + n.id);
        if (move) { [, , n.x, n.y] = move; changed = true; }
      }
      return changed;
    },
    set(view, n) {
      const id = view + ':' + n.id;
      moves.delete(id);
      moves.set(id, [view, n.id, n.x, n.y]);
      if (moves.size > 200) moves.delete(moves.keys().next().value);
      save();
    },
    clear(view) {
      for (const [id, move] of moves) if (move[0] === view) moves.delete(id);
      save();
    },
  };
}

function neighborhood(nodes, edges, focus, expanded) {
  if (!focus) return { nodes, edges };
  const subset = new Set([focus, ...focus.neighbors]);
  if (expanded) for (const n of focus.neighbors) for (const other of n.neighbors) subset.add(other);
  return {
    nodes: nodes.filter(n => subset.has(n)),
    edges: edges.filter(e => subset.has(e.from) && subset.has(e.to)),
  };
}

// Общая поверхность для проекта и чата. В чат по ключу передаются только доступные ему карточки.
export function knowledgeGraph({ items, initialId, open, storageKey, previous,
  typeLabel = type => Object.hasOwn(types, type) ? types[type] : type }) {
  const { nodes, byId, edges } = model(items);
  if (!nodes.length) return { root: h('p', {}, 'Создайте первый объект проекта'), destroy() {} };
  const positions = movedNodes(storageKey, byId);
  const trail = previous?.trail?.filter(id => !id || byId.has(id)) ?? [];
  let focus, hovered, scope, view, visible = [], connections = [], matches = [];
  let expanded = previous?.expanded ?? false, explore = previous?.explore ?? false;
  let filter = previous?.filter ?? '';
  let width = 0, height = 0, x = 0, y = 0, scale = 1, frame;
  let stretchX = 1, stretchY = 1;
  const screenX = n => x + n.x * scale * stretchX;
  const screenY = n => y + n.y * scale * stretchY;
  const pointers = new Map();
  const steps = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const canvas = h('canvas', { 'aria-hidden': 'true' });
  const stage = h('div', { class: 'graph-stage', role: 'group', 'aria-label': 'Узлы и связи' }, canvas);
  const ctx = canvas.getContext('2d');
  const button = (label, text, onclick) => h('button', { type: 'button', title: label, 'aria-label': label, onclick }, text);
  const option = (value, label) => h('option', { value }, label);
  const select = h('select', { class: 'knowledge-select', 'aria-label': 'Объект графа' },
    option('', 'Весь проект'), nodes.map(n => option(n.id, typeLabel(n.type) + ' · ' + n.title)));
  const back = button('Предыдущий центр графа', icon('back'), () => navigate(trail.pop(), false));
  const depth = button('Показать связи на два шага', '2 шага', () => { expanded = !expanded; choose(focus.id); });
  const search = h('input', { type: 'search', placeholder: 'Поиск по названию', 'aria-label': 'Поиск в графе',
    autocomplete: 'off', value: previous?.query || '', maxlength: 300, enterkeyhint: 'go' });
  const clear = button('Очистить поиск в графе', icon('close'), () => { search.value = ''; applyFilters(); search.focus(); });
  const relation = h('select', { 'aria-label': 'Вид связи', class: 'graph-relation' }, option('', 'Все связи'));
  const legend = h('div', { class: 'graph-legend', role: 'group', 'aria-label': 'Тип объекта' });
  const dash = h('span', { class: 'graph-dash' }, 'Источник или общий контекст');
  const title = h('div', { class: 'graph-hint' });
  const summary = h('div', { class: 'graph-count', role: 'status' });
  const scaleLabel = h('output', { 'aria-label': 'Масштаб', 'aria-live': 'off' });
  const mode = button('Переходить по связям при нажатии на узел', [icon('graph'), 'Связи'], () => {
    explore = !explore;
    highlight(null);
  });
  const restore = button('Сбросить расположение узлов', icon('history'), () => { positions.clear(view); choose(select.value); });
  const controls = h('div', { class: 'graph-controls' }, mode,
    button('Уменьшить', '−', () => zoom(1 / 1.3)), scaleLabel,
    button('Приблизить', '+', () => zoom(1.3)),
    button('Вместить граф', 'Вместить', () => fit()), restore);
  const empty = h('div', { class: 'graph-empty' }, 'Нет подходящих объектов',
    button('Сбросить фильтры', 'Сбросить фильтры', () => { resetFilters(); applyFilters(); search.focus(); }));
  const root = h('div', { class: 'knowledge' },
    h('div', { class: 'graph-toolbar' }, h('div', { class: 'graph-target' }, back, select, depth),
      h('div', { class: 'graph-search' }, icon('search'), search, clear), relation),
    legend, h('div', { class: 'graph-field' }, stage, empty),
    h('div', { class: 'graph-footer' }, h('div', { class: 'graph-caption' }, h('div', { class: 'graph-stats' }, summary, dash), title), controls));

  function highlight(node) {
    hovered = node;
    mode.setAttribute('aria-pressed', String(explore));
    if (node) {
      const relations = new Set(connections.filter(e => e.to === node || e.from === node).map(e => relationLabel(e.relation)));
      title.textContent = node.title + (relations.size ? ' · ' + [...relations].join(', ') : '');
    } else {
      title.textContent = search.value.trim() && matches.length
        ? 'Enter покажет связи объекта «' + matches[0].title + '».'
        : explore ? 'Нажмите на узел, чтобы увидеть его окружение.' : 'Нажмите на узел для карточки или включите «Связи».';
    }
    title.title = title.textContent;
    render();
  }

  function activate(n, shift) {
    if (explore || shift) navigate(n.id);
    else open(n.id);
  }
  for (const n of nodes) {
    n.button = h('button', {
      class: 'graph-node', type: 'button', 'data-type': n.type,
      'aria-label': typeLabel(n.type) + ' · ' + n.title,
      'aria-keyshortcuts': 'Shift+Enter ArrowLeft ArrowUp ArrowRight ArrowDown',
      'aria-description': 'Стрелки двигают узел. Shift+Enter показывает его связи.',
      onkeydown: event => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        const step = steps[event.key];
        if (step) {
          event.preventDefault();
          n.x += step[0] * 12 / (scale * stretchX);
          n.y += step[1] * 12 / (scale * stretchY);
          // Держим фокус в пределах рабочей области при перемещении стрелками.
          x += Math.max(22, Math.min(width - 22, screenX(n))) - screenX(n);
          y += Math.max(22, Math.min(height - 22, screenY(n))) - screenY(n);
          positions.set(view, n);
          restore.disabled = false;
          highlight(n);
        } else if (event.key === 'Enter' && event.shiftKey) {
          event.preventDefault();
          navigate(n.id);
        }
      },
      onpointerenter: () => highlight(n), onpointerleave: () => highlight(null),
      onfocus: () => {
        if (screenX(n) < 22 || screenX(n) > width - 22 || screenY(n) < 22 || screenY(n) > height - 55) {
          x += width / 2 - screenX(n);
          y += height / 2 - screenY(n);
        }
        highlight(n);
      },
      onblur: () => highlight(null),
      onclick: event => { if (!event.detail) activate(n, event.shiftKey); },
    }, h('i', { 'aria-hidden': 'true' }), h('span', {}, n.title));
    n.button.style.setProperty('--diameter', Math.min(38, 15 + n.degree * 2) + 'px');
    stage.append(n.button);
  }

  function placeLabels() {
    // Располагаем подпись снизу либо сверху. В плотном графе оставляем приоритет за выбранным узлом.
    const occupied = [];
    const onScreen = visible.filter(n => screenX(n) >= 0 && screenX(n) <= width && screenY(n) >= 0 && screenY(n) <= height);
    const priority = n => n === hovered ? 3 : n === focus ? 2 : 1;
    const ordered = onScreen.sort((a, b) => priority(b) - priority(a) || b.degree - a.degree);
    for (const n of ordered) {
      const px = screenX(n), py = screenY(n);
      const labelWidth = Math.min(width < 600 ? 108 : 150, 12 + n.title.length * 8);
      const left = Math.max(4, Math.min(width - labelWidth - 4, px - labelWidth / 2));
      const right = left + labelWidth;
      const best = [py + 23, py - 57].find(top => {
        if (top < 2 || top > height - 36) return false;
        if (n === hovered) return true;
        if (ordered.length > 300) return n === focus;
        return !occupied.some(r => r.left < right && r.right > left && Math.abs(r.top - top) < 36)
          && !ordered.some(o => o !== n && screenX(o) > left - 12 && screenX(o) < right + 12 &&
            screenY(o) > top - 13 && screenY(o) < top + 47);
      });
      n.button.classList.toggle('hide-label', best === undefined);
      if (best !== undefined) {
        n.button.style.setProperty('--label-width', labelWidth + 'px');
        n.button.style.setProperty('--label-offset', (left - px) + 'px');
        n.button.style.setProperty('--label-top', (best - py) + 'px');
        occupied.push({ left, right, top: best });
      }
    }
  }
  function render() {
    if (frame || !width || !height) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      const colors = getComputedStyle(stage);
      const explicit = colors.getPropertyValue('--graph-link'), inferredColor = colors.getPropertyValue('--graph-dash');
      const neighbors = new Set([hovered]);
      ctx.clearRect(0, 0, width, height);
      for (const edge of connections) {
        const { from, to, inferred } = edge;
        const active = !hovered || hovered === from || hovered === to;
        if (active && hovered) neighbors.add(hovered === from ? to : from);
        ctx.strokeStyle = inferred ? inferredColor : explicit;
        ctx.globalAlpha = active ? 1 : .16;
        ctx.lineWidth = active && hovered ? 2 : 1;
        ctx.setLineDash(inferred ? [4, 5] : []);
        ctx.beginPath();
        ctx.moveTo(screenX(from), screenY(from));
        // На выделенной связи стрелка показывает направление, даже для входящих упоминаний.
        const tx = screenX(to), ty = screenY(to);
        ctx.lineTo(tx, ty);
        ctx.stroke();
        if (active && hovered) {
          ctx.setLineDash([]);
          ctx.beginPath();
          const angle = Math.atan2(ty - screenY(from), tx - screenX(from));
          const gap = scale < .5 ? 13 : Math.min(19, 7.5 + to.degree) + 6;
          const ax = tx - Math.cos(angle) * gap, ay = ty - Math.sin(angle) * gap;
          for (const delta of [-.5, .5]) {
            ctx.moveTo(ax, ay);
            ctx.lineTo(ax - 8 * Math.cos(angle + delta), ay - 8 * Math.sin(angle + delta));
          }
          ctx.stroke();
        }
      }
      for (const n of visible) {
        const px = screenX(n), py = screenY(n);
        n.button.style.transform = 'translate(' + px + 'px,' + py + 'px) translate(-50%,-50%)';
        n.button.classList.toggle('dim', !!hovered && !neighbors.has(n));
        n.button.classList.toggle('active', n === hovered || n === focus);
        n.button.classList.toggle('compact-node', scale < .5);
      }
      placeLabels();
      scaleLabel.textContent = Math.round(scale * 100) + '%';
    });
  }

  function fit() {
    if (!width || !height || !visible.length) return;
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const n of visible) {
      left = Math.min(left, n.x);
      right = Math.max(right, n.x);
      top = Math.min(top, n.y);
      bottom = Math.max(bottom, n.y);
    }
    const horizontal = Math.max(24, width - (width < 600 ? 70 : 150)) / Math.max(1, right - left);
    const vertical = Math.max(24, height - Math.min(110, .35 * height)) / Math.max(1, bottom - top);
    scale = Math.max(.02, Math.min(1.25, horizontal, vertical));
    stretchX = Math.min(Math.max(2.4, width / height), horizontal / scale);
    stretchY = Math.min(Math.max(2.4, height / width), vertical / scale);
    x = (width - scale * stretchX * (left + right)) / 2;
    y = (height - scale * stretchY * (top + bottom)) / 2 - (height < 310 ? 0 : 12);
    render();
  }

  function zoom(factor, px = width / 2, py = height / 2) {
    const next = Math.max(.02, Math.min(4, scale * factor));
    x = px + (x - px) * next / scale;
    y = py + (y - py) * next / scale;
    scale = next;
    render();
  }

  function resetFilters() {
    filter = '';
    search.value = '';
    relation.value = '';
  }
  function applyFilters() {
    const words = normalize(search.value.trim()).split(/\s+/);
    clear.hidden = !search.value;
    const kind = relation.value;
    const links = kind ? scope.edges.filter(e => e.relation === kind) : scope.edges;
    const linked = kind && new Set(links.flatMap(e => [e.from, e.to]));
    matches = scope.nodes.filter(n => (!filter || n.type === filter) && (!linked || linked.has(n)) &&
      words.every(word => n.name.includes(word)));
    // При фильтрации по названию или типу сохраняем путь от центра до совпадения.
    const shown = new Set(matches);
    if (shown.size && focus) {
      shown.add(focus);
      if (expanded && !kind && (filter || search.value.trim())) {
        for (const n of matches) {
          if (n === focus || focus.neighbors.has(n)) continue;
          for (const via of n.neighbors) if (focus.neighbors.has(via)) shown.add(via);
        }
      }
    }
    visible = [...shown];
    connections = links.filter(e => shown.has(e.from) && shown.has(e.to));
    for (const n of nodes) n.button.hidden = !shown.has(n);
    for (const chip of legend.children) chip.setAttribute('aria-pressed', String(chip.dataset.type === filter));
    empty.hidden = !!visible.length;
    dash.hidden = !connections.some(e => e.inferred);
    const found = matches.length !== shown.size ? 'Найдено ' + matches.length + ' · ' : '';
    summary.textContent = found + plural(visible.length, 'узел', 'узла', 'узлов') + ' · ' +
      plural(connections.length, 'связь', 'связи', 'связей');
    highlight(null);
    fit();
  }

  function choose(id, kind = relation.value) {
    focus = byId.get(id);
    select.value = focus?.id ?? '';
    depth.hidden = !focus;
    depth.setAttribute('aria-pressed', String(expanded));
    back.hidden = !trail.length;
    scope = neighborhood(nodes, edges, focus, expanded);
    const counts = new Map([['', scope.nodes.length]]);
    for (const { type } of scope.nodes) counts.set(type, (counts.get(type) ?? 0) + 1);
    if (!counts.has(filter)) filter = '';
    legend.replaceChildren(...Array.from(counts, ([type, count]) => {
      const label = type ? typeLabel(type) : 'Все';
      const chip = button(label + ' · ' + count, [label, h('span', {}, count)], () => {
        filter = type === filter ? '' : type;
        applyFilters();
      });
      chip.className = 'graph-type';
      chip.dataset.type = type;
      return chip;
    }));
    const kinds = new Set(scope.edges.map(e => e.relation));
    relation.replaceChildren(option('', 'Все связи'), ...Array.from(kinds, key => option(key, relationLabel(key))));
    relation.disabled = !kinds.size;
    relation.value = kinds.has(kind) ? kind : '';
    view = select.value + (focus && expanded ? ':2' : ':1');
    layout(scope.nodes, scope.edges, focus);
    restore.disabled = !positions.apply(view, scope.nodes);
    applyFilters();
  }

  function navigate(id, remember = true) {
    const from = focus?.id ?? '';
    if (remember && id !== from) {
      trail.push(from);
      if (trail.length > 30) trail.shift();
    }
    resetFilters();
    choose(id);
    select.focus({ preventScroll: true });
  }
  search.oninput = relation.onchange = applyFilters;
  search.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === 'Enter' && search.value.trim() && matches.length) {
      event.preventDefault();
      navigate(matches[0].id);
    } else if (event.key === 'Escape' && search.value) {
      event.preventDefault();
      event.stopPropagation();
      clear.click();
    }
  };
  select.onchange = () => navigate(select.value);
  choose(previous?.id ?? initialId, previous?.relation);
  let firstResize = true;
  const resize = new ResizeObserver(() => {
    width = stage.clientWidth;
    height = stage.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    fit();
    if (firstResize && previous?.searchFocus && !root.closest('[inert]') && !root.contains(document.activeElement)) {
      search.focus({ preventScroll: true });
      search.setSelectionRange(...previous.searchFocus);
    }
    firstResize = false;
  });
  resize.observe(stage);
  const theme = new MutationObserver(render);
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
  const appearance = matchMedia('(prefers-color-scheme: dark)');
  appearance.addEventListener('change', render);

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
    if (pointers.size === 2) {
      // После щипка оставшийся палец двигает поле, даже если начал жест на узле.
      for (const pointer of pointers.values()) {
        pointer.node = null;
        pointer.dragged = true;
      }
    }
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
    if (!pointer?.node) return;
    if (pointer.dragged) {
      positions.set(view, pointer.node);
      restore.disabled = false;
    } else activate(pointer.node, event.shiftKey);
  };
  stage.onlostpointercapture = event => pointers.delete(event.pointerId);
  return {
    root,
    get state() {
      const searchFocus = document.activeElement === search ? [search.selectionStart, search.selectionEnd] : null;
      return { id: select.value, trail, expanded, explore, filter, relation: relation.value, query: search.value, searchFocus };
    },
    destroy() {
      resize.disconnect();
      theme.disconnect();
      appearance.removeEventListener('change', render);
      cancelAnimationFrame(frame);
    },
  };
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

export function evidence(report, open, question) {
  const { sources } = report;
  const label = Number.isInteger(report.indexed) ? 'Источники ответа · ' + sources.length + ' из ' + report.indexed : 'Источники ответа';
  const panel = h('details', { class: 'knowledge-evidence' }, h('summary', {}, label));
  if (question) panel.append(h('strong', {}, question));
  for (const [index, source] of sources.entries()) {
    const meta = [
      Number.isInteger(source.version) && 'Версия ' + source.version,
      Number.isInteger(source.part) && 'Фрагмент ' + source.part,
      Number.isFinite(source.cosine) && 'Сходство ' + source.cosine.toLocaleString('ru'),
    ].filter(Boolean);
    const details = h('details', {}, h('summary', {}, '[' + (index + 1) + '] ' + source.title), h('p', {}, source.body));
    if (open && typeof source.id === 'string' && /^[a-f0-9-]{36}$/i.test(source.id)) {
      details.append(h('button', { type: 'button', class: 'btn', onclick: () => open(source.id) }, 'Открыть документ'));
    }
    panel.append(h('div', {}, details, h('small', {}, meta.join(' · '))));
  }
  panel.append(h('p', { class: 'knowledge-answer' }, report.answer));
  return panel;
}
