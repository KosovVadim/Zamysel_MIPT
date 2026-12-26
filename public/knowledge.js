import { h, icon } from '/ui.js';

const labels = {
  routed_to: 'Назначенная нода', context: 'Материалы', about: 'Касается', mentions: 'Упоминает',
  applies_to: 'Участвует в программе', advised_by: 'Эксперт',
};

// Источники RAG записаны в результате задачи. Рёбра проекта живут отдельно.
export function readAnswer(task) {
  if (task?.status !== 'done') return;
  try {
    const report = JSON.parse(task.result);
    if (typeof report.answer === 'string' && Array.isArray(report.sources)) return report;
  } catch {
    // Старые задачи могут содержать обычный текст.
  }
}

export function knowledgeGraph({ object, node, shared, report, open, relationLabels = {} }) {
  const root = h('div', { class: 'knowledge' });
  const card = (item, subtitle, style = '') => {
    const id = item.toId ?? item.fromId ?? item.id;
    const content = [icon(item.type), h('span', {}, item.title, subtitle && h('small', {}, subtitle))];
    const props = { class: 'knowledge-card ' + style };
    return open ? h('button', { ...props, type: 'button', onclick: () => open(id) }, content) : h('div', props, content);
  };
  const group = (title, items, arrow = '↓') => {
    if (items.length) root.append(
      h('div', { class: 'knowledge-edge' }, arrow && h('span', { 'aria-hidden': 'true' }, arrow), title),
      h('div', { class: 'knowledge-items' }, items),
    );
  };
  const incoming = object.incoming ?? [];
  if (incoming.length) {
    group('Входящие связи', incoming.map(link => card(link, labels[link.relation] ?? link.relation)), '');
    root.append(h('div', { class: 'knowledge-edge', 'aria-hidden': 'true' }, '↓'));
  }
  root.append(card(object, object.type === 'task' ? 'Задача' : null, 'focus'));
  const groups = new Map();
  for (const link of object.links) {
    if (!groups.has(link.relation)) groups.set(link.relation, []);
    groups.get(link.relation).push(link);
  }
  for (const [relation, links] of groups) {
    group(relationLabels[relation] ?? labels[relation] ?? relation, links.map(link => card(link)));
    if (relation === 'routed_to' && node) {
      group('Материалы ноды', node.links.filter(link => link.relation === 'context').map(link => card(link)));
    }
  }
  if (shared.length) group('Общий контекст проекта', shared.map(item => card(item)), '');
  if (!object.links.length && !incoming.length && !shared.length && !report) {
    root.append(h('p', {}, 'У этой карточки пока нет связей.'));
  }
  if (report) {
    const sources = report.sources.filter(s => s && typeof s.title === 'string' && typeof s.body === 'string');
    const heading = Number.isInteger(report.indexed) ? 'Источники ответа · ' + sources.length + ' из ' + report.indexed : 'Источники ответа';
    const evidence = h('div', { class: 'knowledge-evidence' }, h('h3', {}, heading));
    for (const source of sources) {
      const score = Number.isFinite(source.cosine) ? ' · Сходство ' + source.cosine.toLocaleString('ru') : '';
      const details = h('details', {}, h('summary', {}, source.title), h('p', {}, source.body));
      if (open && source.id) details.append(h('button', { type: 'button', class: 'btn', onclick: () => open(source.id) }, 'Открыть документ'));
      evidence.append(h('div', {}, details, h('small', {}, 'Версия ' + source.version + score)));
    }
    evidence.append(h('p', { class: 'knowledge-answer' }, report.answer));
    return h('div', { class: 'knowledge-layout' }, root, evidence);
  }
  return root;
}
