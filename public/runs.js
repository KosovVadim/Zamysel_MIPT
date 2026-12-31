import { busy, failure, h, icon, iconButton, moment, plural, skeleton, toast } from '/ui.js';

const templates = {
  'Стартап': [
    ['Клиенты и спрос', 'Опиши первых клиентов и предложи вопросы для интервью, чтобы проверить спрос.'],
    ['Первая версия продукта', 'Выбери ключевую функцию для MVP, опиши путь клиента и критерии успеха.'],
    ['Экономика пилота', 'Предложи модель дохода, перечисли расходы и допущения для расчёта окупаемости.'],
  ],
  'Разработка': [
    ['Интерфейс', 'Опиши пользовательский сценарий, экраны, состояния загрузки и ошибки.'],
    ['API и данные', 'Предложи контракт API, модель данных и границы доступа.'],
    ['Тестирование', 'Составь проверки основных сценариев, граничных случаев и критерии приёмки.'],
  ],
  'Исследование': [
    ['Аргументы в пользу идеи', 'Выдели подтверждения в материалах проекта. Укажи источники и пробелы в данных.'],
    ['Критика гипотезы', 'Найди противоречия и альтернативные объяснения. Предложи эксперимент, который опровергнет гипотезу.'],
  ],
  'Свой план': [[], []],
};
const statuses = {
  todo:'В очереди', doing:'В работе', done:'Готово', blocked:'Препятствие',
  waiting:'Ждёт результатов', cancelled:'Отменено', deleted:'Удалено',
};
const status = value => h('span', { class:'badge ' + value }, statuses[value]);
const progress = run => run.tasks.filter(t => t.status === 'done').length + ' из ' + run.tasks.length;
const hint = text => h('p', { class:'run-hint' }, text);
const label = (name, field) => h('label', {}, name, field);
const input = (value, placeholder) => h('input', { class:'input', required:true, maxlength:160, value, placeholder });
const text = (value, placeholder) => h('textarea', { class:'input', rows:2, maxlength:4000, value, placeholder });

export function projectRuns(p, { call, sheet, back, object, pull, keyer, nodes, signalLabel, button, panel, header }) {
  const path = '/projects/' + p.id + '/runs';
  const get = sub => call(p, 'GET', path + sub);
  const post = (sub, body, key) => call(p, 'POST', path + sub, { ...body, requestId:key(body) });

  function history(sourceId) {
    const box = h('div', {});
    sheet('История запусков', box, { project:p });
    list(box, sourceId);
  }
  async function list(box, sourceId, cursor, preview = false) {
    const next = h('div', {}, skeleton(1));
    box.append(next);
    try {
      const q = new URLSearchParams({ limit:preview ? '3' : '20', ...(sourceId && {sourceId}), ...(cursor && {cursor}) });
      const { items, nextCursor } = await get('?' + q);
      if (!box.isConnected) return;
      const more = e => { e.currentTarget.remove(); list(box, sourceId, nextCursor); };
      next.replaceChildren(...(items.length ? [
        h('ul', { class:'list' }, items.map(run => h('li', {},
          h('button', { type:'button', class:'row run-row', onclick:() => inspect(run) },
            icon('graph'), h('div', {}, h('strong', {}, run.title), h('small', {}, moment(run.createdAt), ' · Готово ', progress(run))),
            status(run.status))))),
        nextCursor && button(preview ? 'Все запуски' : 'Показать ещё', preview ? () => history() : more, 'quiet'),
      ].filter(Boolean) : [h('p', { class:'panel-info' }, preview
        ? 'Разделите работу над одной идеей между нодами. Когда все ответят, одна из них соберёт общий итог.'
        : 'Здесь появятся запуски по этой карточке.')]));
    } catch (e) {
      next.replaceChildren(failure(e, () => { next.remove(); list(box, sourceId, cursor, preview); }));
    }
  }

  function compose(source) {
    const box = h('div', {}, skeleton(3));
    const layer = sheet('Совместная работа', box, { project:p });
    const load = async () => {
      try {
        const profiles = await nodes();
        const active = profiles.filter(n => n.id !== p.manifest.infobotNodeId && n.fields.state === 'active');
        if (box.isConnected) box.replaceChildren(form(active));
      } catch (e) { box.replaceChildren(failure(e, load)); }
    };
    load();

    function form(active) {
      const key = keyer(), error = h('p', { class:'error', role:'alert' });
      const goal = input(source?.title.slice(0,160), 'Например, запустить доставку для кампуса');
      const brief = text('', 'Что важно учесть всем исполнителям?');
      const related = new Map();
      for (const link of [...source?.incoming ?? [], ...source?.links ?? []]) {
        if (['task','file','note','shared_context'].includes(link.type))
          related.set(link.fromId || link.toId, link.title);
      }
      const materials = new Set();
      const extras = related.size ? h('details', {class:'worker-mcp run-materials'},
        h('summary', {}, 'Приложить связанные материалы'),
        hint('До 12 карточек для всех нод. Можно выбрать отчёты Jira и результаты предыдущих запусков.'),
        [...related].map(([id,title]) => h('label', {class:'run-toggle'},
          h('input', {type:'checkbox', onchange:e => {
            if (!e.target.checked) materials.delete(id);
            else if (materials.size < 12) materials.add(id);
            else { e.target.checked = false; toast('Можно выбрать до 12 карточек'); }
          }}), title))) : null;
      const summary = h('small', { role:'status' });
      const plan = h('div', { class:'run-plan', onchange:describe });
      const picker = h('select', { class:'input', 'aria-label':'Шаблон поручений', onchange:showPlan },
        Object.keys(templates).map(name => new Option(name, name)));
      const add = button('Добавить поручение', addRow, 'quiet', 'plus');
      const plans = new Map();
      const together = h('input', { type:'checkbox', checked:true, onchange:() => {
        final.el.hidden = !together.checked;
        final.title.required = together.checked;
        describe();
      } });
      const final = row(['Общий итог', 'Составь короткий план действий для команды. Укажи, какие решения ещё нужно принять.'], true);
      function row([name = '', instructions = ''], synthesis = false) {
        const title = input(name, 'Название поручения');
        const description = text(instructions, 'Ожидаемый результат');
        const node = h('select', { class:'input', onchange:() => { node.title = node.selectedOptions[0].text; } }, new Option('Авто', 'auto'),
          active.map(n => new Option(n.title + ' · ' + signalLabel(n.connection)[0], n.id)));
        const remove = iconButton('close', 'Убрать поручение', () => { el.remove(); numberTasks(); });
        const el = h('div', { class:'run-entry' },
          h('div', { class:'run-fields' }, title, node, !synthesis && remove),
          h('details', { class:'worker-mcp' }, h('summary', {}, 'Инструкция'), description));
        function number(index) {
          const suffix = synthesis ? 'для итога' : String(index + 1);
          title.setAttribute('aria-label', synthesis ? 'Название итога' : 'Поручение ' + suffix);
          node.setAttribute('aria-label', 'Нода ' + suffix);
          description.setAttribute('aria-label', 'Инструкция ' + suffix);
          remove.setAttribute('aria-label', 'Убрать поручение ' + suffix);
        }
        number(0);
        return { el, title, node, remove, number, read:() => ({
          title:title.value.trim(), description:description.value.trim(), nodeId:node.value,
        }) };
      }
      function describe() {
        const rows = plans.get(picker.value);
        const pinned = rows[0].node.value;
        const single = pinned !== 'auto' && rows.every(r => r.node.value === pinned);
        summary.textContent = [
          plural(rows.length, 'поручение', 'поручения', 'поручений') + (together.checked ? ' и итог' : ''),
          single ? 'Все поручения у одной ноды' : !online ? 'Нет связи с исполнителями' : '',
        ].filter(Boolean).join(' · ');
      }
      // Смена шаблона не стирает уже отредактированные поручения.
      function numberTasks() {
        const rows = plans.get(picker.value).filter(r => r.el.parentElement === plan);
        plans.set(picker.value, rows);
        rows.forEach((r, i) => { r.number(i); r.remove.disabled = rows.length <= 2; });
        add.disabled = rows.length >= 12;
        describe();
      }
      function addRow() {
        const r = row([]);
        plans.get(picker.value).push(r);
        plan.append(r.el);
        numberTasks();
        r.title.focus();
      }
      function showPlan() {
        const name = picker.value;
        if (!plans.has(name)) plans.set(name, templates[name].map(t => row(t)));
        plan.replaceChildren(...plans.get(name).map(r => r.el));
        numberTasks();
      }
      const online = active.filter(n => n.connection?.online).length;
      showPlan();
      const submit = h('button', { type:'submit', class:'btn main' }, 'Запустить');
      const onsubmit = event => {
        event.preventDefault();
        const rows = plans.get(picker.value);
        const empty = [goal, ...rows.map(r => r.title), ...(together.checked ? [final.title] : [])].find(el => !el.value.trim());
        if (empty) { empty.focus(); error.textContent = 'Заполните название.'; return; }
        busy(submit, async () => {
          error.textContent = '';
          const run = await post('', {
            title:goal.value.trim(), brief:brief.value.trim(), sourceId:source?.id,
            materialIds: materials.size ? [...materials] : undefined,
            tasks:rows.map(r => r.read()), synthesis:together.checked ? final.read() : undefined,
          }, key);
          if (layer.el.isConnected && !layer.el.inert) { await back(); inspect(run); }
          else toast('Поручения добавлены в очередь');
          await pull(p);
        }, e => { error.textContent = e.message; });
      };
      return h('form', { class:'form run-form', onsubmit },
        source && h('div', { class:'run-bar' }, h('strong', {}, icon(source.type), source.title), button('История запусков', () => history(source.id), 'quiet', 'history')),
        label('Общая цель', goal), label('Контекст для всех нод', brief),
        extras,
        !source && hint('Цель и контекст сохранятся в новой заметке. Для работы по существующей карточке нажмите в ней «Совместная работа».'),
        h('div', { class:'run-bar' }, h('h3', {}, 'Параллельные поручения'), picker),
        plan, add,
        h('label', { class:'run-toggle' }, together, 'Собрать итог после всех ответов'), final.el,
        hint(online ? 'На связи ' + plural(online, 'нода', 'ноды', 'нод') + '. ' + (online === 1 ? 'Для параллельной работы подключите вторую ноду. ' : '') +
          'Авто учитывает связь, ключевые слова и нагрузку. При ручном выборе задача ждёт выбранную ноду.'
          : 'Исполнители пока не на связи. Задачи останутся в очереди. Подключите исполнителей в карточках нод. Для параллельной работы нужны хотя бы две ноды.'),
        h('div', { class:'run-submit' }, error, h('div', {}, summary, submit)));
    }
  }

  // Поля формы не участвуют в опросе. Следим только за открытым запуском.
  function inspect(run) {
    let timer, previous, closed = false, writing = false, generation = 0;
    const box = h('div', { class:'form run-report' });
    const error = h('p', { class:'error', role:'alert' });
    const layer = sheet('Ход работы', [box, error], { project:p, onClose:() => { closed = true; clearTimeout(timer); } });
    async function refresh() {
      if (closed || writing) return;
      clearTimeout(timer);
      const turn = ++generation;
      try {
        if (document.hidden || layer.el.inert) return;
        const fresh = await get('/' + run.id);
        if (!closed && turn === generation) { error.textContent = ''; render(fresh); }
      } catch (e) {
        if (!closed && turn === generation) error.textContent = e.message;
      } finally {
        if (!closed && turn === generation) timer = setTimeout(refresh, 5000);
      }
    }
    function act(action, taskId) {
      // При новом препятствии у поручения новая версия и собственная кнопка повтора.
      const key = keyer();
      return e => {
        const target = e.currentTarget;
        return busy(target, async () => {
          if (writing) return;
          writing = true;
          ++generation;
          clearTimeout(timer);
          try {
            const fresh = await post('/' + run.id + '/control', { action, taskId }, key);
            if (action === 'cancel' && target.isConnected && !target.closest('[inert]')) await back();
            if (!closed) { error.textContent = ''; render(fresh); }
            void pull(p);
          } finally {
            writing = false;
            if (!closed) timer = setTimeout(refresh, 5000);
          }
        });
      };
    }
    function cancel() {
      sheet('Отменить запуск?', [
        h('p', {}, 'Незавершённые поручения остановятся. Готовые результаты сохранятся. Возобновить отменённый запуск нельзя.'),
        button('Подтвердить отмену', act('cancel'), 'danger'),
      ], { project:p });
    }
    function stage(t) {
      const route = [t.nodeTitle || (t.status === 'cancelled' ? '' : t.automatic ? 'Подбор ноды' : 'Без ноды'), t.nodeTitle && t.automatic && 'Авто',
        t.attempts > 0 && plural(t.attempts, 'попытка', 'попытки', 'попыток')].filter(Boolean).join(' · ');
      return h('div', { class:'run-stage' },
        h('button', { type:'button', class:'run-row', disabled:t.status === 'deleted', onclick:() => object(t.id) },
          icon(t.synthesis ? 'shared_context' : ['deleted','cancelled'].includes(t.status) ? 'alert' : t.status),
          h('div', {}, h('strong', {}, t.title), h('small', {}, route)), status(t.status)),
        t.result && h('p', { class:'text' }, t.result),
        t.result?.length >= 600 && button('Полный результат', () => object(t.id), 'quiet', 'external'),
        t.status === 'blocked' && button('Повторить поручение', act('retry',t.id), 'quiet', 'history'));
    }
    function render(data) {
      const json = JSON.stringify(data);
      if (json === previous) return;
      previous = json;
      const ended = ['done', 'cancelled'].includes(data.status);
      const final = data.tasks.find(t => t.synthesis);
      const done = data.tasks.filter(t => t.status === 'done').length;
      box.replaceChildren(...[
        h('div', { class:'run-bar' }, h('h3', {}, data.title), status(data.status)),
        data.sourceTitle && button(data.sourceTitle === data.title ? 'Открыть исходную карточку' : data.sourceTitle, () => object(data.sourceId), 'quiet', 'note'),
        data.brief && h('p', { class:'text context-memory' }, data.brief),
        h('div', { class:'run-meter', role:'status' }, 'Готово ' + progress(data), h('progress', { max:data.tasks.length, value:done })),
        h('div', { class:'run-stages' }, data.tasks.filter(t => !t.synthesis).map(stage)),
        final && h('div', {}, h('h3', {}, 'После всех поручений'), stage(final)),
        !ended && data.tasks.some(t => t.status === 'todo' && !t.nodeId) && hint('Есть задачи без исполнителя. Они ждут подходящую ноду.'),
        !ended && data.tasks.filter(t => t.status === 'blocked').length > 1 && button('Повторить все с препятствиями', act('retry'), '', 'history'),
        h('div', { class:'run-bar' }, button('Обновить', refresh, 'quiet', 'history'),
          !ended && button('Отменить запуск', cancel, 'danger')),
      ].filter(Boolean));
    }
    render(run);
    refresh();
  }

  return { compose, panel:() => {
    const box = h('div', { class:'run-list' });
    list(box, undefined, undefined, true);
    return panel(header('Совместная работа', button('Новый запуск', () => compose(), 'inline', 'plus')), box);
  } };
}
