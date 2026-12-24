import type { analyze, Edge } from './graph.ts';

const mutations = 'POST /projects/{projectId}/mutations';
const query = 'POST /query';
const apply = 'Graph.#apply', save = 'Graph.#save', once = 'Graph.#once', validate = 'Graph.#validateLinks';
const entry = [[mutations, 'MCP mutate'], ['Graph.mutate'], [once], [apply]];

type Scenario = {
  id: string; title: string; summary: string; focus: string; rows: string[][];
  related: string[]; tests: string[];
  // Disambiguate multiple calls to the same target, e.g. patch vs link.
  sites?: Record<string, string>;
  relation?: { from: string; label: string; to: string };
};

const scenarios: Scenario[] = [
  {
    id: 'link', title: 'Связать задачу с контекстом', focus: apply,
    summary: 'Как проверить цель и сохранить ссылку на материал?',
    relation: { from: 'task', label: 'about', to: '*' },
    rows: [...entry, [validate, save], ['objects', 'edges', 'emit']],
    sites: { [save]: "op.op === 'link'", edges: 'insert into edges' },
    related: ['task', '*', 'note', 'file', 'linkContext', 'web.mutate', 'Graph.get'], tests: ['UI · about', 'Связи и права'],
  },
  {
    id: 'dispatch', title: 'Назначить ноду', focus: 'dispatch',
    summary: 'Как профиль, ключевые слова и нагрузка влияют на выбор исполнителя?',
    relation: { from: 'task', label: 'routed_to', to: 'node' },
    rows: [...entry, ['dispatch', save], ['matchesKeyword', 'edges']],
    sites: { [save]: 'links: route.links', edges: 'insert into edges' },
    related: ['task', 'node', 'nodeContext', 'queue', 'nodeList'], tests: ['Очередь нод'],
  },
  {
    id: 'read', title: 'Прочитать карточку', focus: 'Graph.get',
    summary: 'Как получить объект, его исходящие и входящие связи, источники и вложение?',
    rows: [['GET /projects/{projectId}/objects/{id}', 'MCP query'], ['Graph.get'], ['requireMember', 'edges', 'sources'], ['memberships']],
    related: ['objects', 'attachments', 'task', 'Graph.list', 'filterSql'], tests: ['Чтение связей'],
  },
  {
    id: 'create', title: 'Создать объект', focus: 'Graph.create',
    summary: 'Как из операции create получается карточка со связями и первой версией?',
    rows: [...entry, ['Graph.create'], [validate, 'objects', 'revisions']],
    related: ['task', 'startup', 'expert', 'program', 'edges', 'indexText', 'emit'], tests: ['Связи и права'],
  },
  {
    id: 'patch', title: 'Объединить правки', focus: 'merge',
    summary: 'Что произойдёт, если два участника изменят одну карточку с одной базовой версии?',
    rows: [...entry, ['merge', 'conflict', save], ['same', 'revisions']],
    sites: { [save]: '{ ...next, links }' },
    related: ['Graph.#validate', 'requests', 'emit'], tests: ['A08 · Конфликт'],
  },
  {
    id: 'index', title: 'Индексировать текст', focus: 'indexText',
    summary: 'Как новая версия текста попадает в поиск и в очередь расчёта векторов?',
    rows: [['Graph.create', save, 'Files.#extract'], ['indexText'], ['fragments', 'chunks', 'outbox'], ['split']],
    sites: { chunks: 'insert into chunks' },
    related: ['Files.#drain', 'Files.#embed', 'Embedder.embed', 'file', 'note'], tests: ['Индексация'],
  },
  {
    id: 'search', title: 'Найти по смыслу', focus: 'Search.search',
    summary: 'Где объединяются точное совпадение, поиск по словам и близость векторов?',
    rows: [[query, 'MCP query'], ['Search.search'], ['filterSql', 'Search.#load', 'Embedder.embed'], ['edges', 'chunks']],
    related: ['dot', 'localEmbedder', 'memberships', 'sources', 'indexText'], tests: ['A05 · Поиск'],
  },
  {
    id: 'sync', title: 'Получить изменения', focus: 'Graph.sync',
    summary: 'Как по курсору восстановить изменения, доступные конкретному участнику?',
    rows: [['POST /projects/{projectId}/sync', 'MCP sync'], ['Graph.sync'], ['events', 'revisions', 'patchOf']],
    related: ['emit', 'matches', 'requireMember', 'Graph.manifest'], tests: ['A10 · Дельта'],
  },
];

const descriptions: Record<string, string> = {
  [mutations]: 'Принимает пакет операций веб-клиента. Передаёт проект, участника, операции и traceId в общий сервис.',
  'MCP mutate': 'Агент вызывает mutate с тем же набором операций и правами пользователя.',
  'Graph.mutate': 'Проверяет членство и выполняет каждую операцию пакета в своей транзакции.',
  [once]: 'Сверяет requestId и хеш тела с прошлым запросом. Успешный повтор получает сохранённый результат.',
  [apply]: 'Выбирает обработчик по op. Для link проверяет, нет ли уже такой связи, валидирует цель и передаёт новый список в #save. Для unlink исключает связь из списка.',
  [validate]: 'Проверяет имя связи по схеме, существование цели в том же проекте и допустимый тип. Запрещает ссылку на себя.',
  [save]: 'Вычисляет разницу между списками связей. Записывает изменения в edges, сохраняет версию и создаёт событие. Пустая правка не меняет версию.',
  edges: 'Одна строка хранит направление от from_id к to_id и имя relation. Первичный ключ исключает повтор одного и того же ребра.',
  emit: 'Увеличивает номер события проекта и записывает автора, канал и изменения в events.',
  'Graph.get': 'Загружает карточку и соседей. По from_id разделяет их на links и incoming, скрывая удалённые объекты.',
  'Graph.create': 'Загружает схему, подставляет значения по умолчанию, проверяет поля и связи. Сохраняет объект и первую ревизию.',
  dispatch: 'Выбирает активную ноду вручную или по совпадениям ключевых слов. При равном числе совпадений приоритет у менее загруженной ноды.',
  merge: 'Сравнивает базовое, текущее и предлагаемое значения каждого поля. Возвращает конфликт, если поле уже изменили иначе.',
  indexText: 'Формирует фрагменты и сравнивает хеш текста. При изменении обновляет chunks и ставит задание embed в outbox.',
  'Search.search': 'Ограничивает выборку доступными актуальными версиями, объединяет три способа поиска и оставляет лучший фрагмент на объект.',
  'Graph.sync': 'Проверяет владельца, фильтр и срок курсора. Сравнивает соседние ревизии для каждого события и возвращает следующую страницу изменений.',
  linkContext: 'В карточке задачи выбор результата поиска создаёт операцию link с relation = about и идентификатором материала.',
};

export function describe({ nodes, edges, sources }: ReturnType<typeof analyze>) {
  for (const node of nodes) node.description ??= descriptions[node.id];
  return scenarios.map(({ sites, ...scenario }) => {
    const { rows, related, tests, id } = scenario;
    for (const key of [...rows.flat(), ...related, ...tests]) {
      if (!nodes.some(n => n.id === key)) throw new Error(`${id}: нет узла ${key}`);
    }
    const links: Edge[] = [];
    // Only show actual direct dependencies between adjacent stages.
    for (const [i, row] of rows.entries()) {
      if (!i) continue;
      for (const to of row) {
        const candidates = edges.filter(e => rows[i - 1].includes(e.from) && e.to === to);
        const site = sites?.[to];
        for (const from of new Set(candidates.map(e => e.from))) {
          const edge = candidates.find(e => e.from === from && (!site || sources[e.file][e.line - 1].includes(site)));
          if (edge) links.push(edge);
        }
        if (!links.some(e => e.to === to)) throw new Error(`${id}: нет перехода к ${to}`);
      }
    }
    for (const from of rows[0]) if (!links.some(e => e.from === from)) throw new Error(`${id}: нет входа ${from}`);
    const rule = scenario.relation;
    const relation = rule && edges.find(e => e.kind === 'relation' && e.from === rule.from && e.label === rule.label && e.to === rule.to);
    if (rule && !relation) throw new Error(`${id}: нет связи ${rule.label}`);
    return { ...scenario, relation, links };
  });
}
