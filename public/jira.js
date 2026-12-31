// Управление внешней очередью остаётся у владельца. В проект попадает только выбранная сводка.
import { busy, failure, h, icon, moment, outLink, skeleton, toast } from '/ui.js';

const states = {
  unassigned: ['Ждёт назначения', 'todo'], queued: ['В очереди', 'todo'], running: ['В работе', 'doing'],
  verified: ['Проверено', 'done'], failed: ['Ошибка', 'blocked'], blocked: ['Остановлено', 'blocked'],
  needs_clarification: ['Нужно уточнение', 'blocked'], cancelled: ['Отменено', 'unknown'],
};
const waiting = j => ['queued', 'unassigned'].includes(j.status);
const active = j => waiting(j) || j.status === 'running';
const ticket = j => j.ticket.key + ' · ' + j.ticket.title;
const source = j => j.demo ? 'Тестовый прогон' : j.liveSample ? 'Пример с моделью' : 'Jira';
const byId = (rows, id) => rows.find(r => r.id === id);
const join = (...parts) => parts.filter(Boolean).join(' · ');
const meta = (...items) => h('p', { class:'meta' }, ...items);
const group = (...items) => h('div', { class:'worker-options' }, items);
const badge = (text, tone) => h('span', { class:'badge ' + tone }, text);
const list = rows => h('ul', { class:'list' }, rows.map(r => h('li', {}, r)));
const row = (glyph, name, subtitle, onclick) => h(onclick ? 'button' : 'div', { class:'row', onclick },
  icon(glyph), h('div', {}, h('strong', {}, name), subtitle && h('small', {}, subtitle)));
const btn = (label, run, kind = '', glyph) => h('button', { type:'button', class:'btn ' + kind,
  onclick:e => busy(e.currentTarget, run) }, glyph && icon(glyph), label);
const field = (label, input) => h('label', {}, label, input);
const select = (name, choices, onchange) => h('select', { class:'input', 'aria-label':name, onchange },
  choices.map(([value, title]) => new Option(title, value)));
const info = (...kids) => h('div', { class:'worker-status' }, h('div', {class:'worker-info'}, kids));
const toolList = (d, tools) => tools.map(id => d.toolNames[id] || id).join(', ');
const available = (d, item, demo) => d.nodes.filter(n => n.online && n.paired && !n.paused && !n.blocker &&
  (n.agent === 'fixture') === demo && item.tools.every(t => (n.availableTools ?? n.tools).includes(t)));
const choices = nodes => nodes.map(n => [n.id, join(n.name, n.waitingFor && 'занята')]);
const modelWarning = 'Нода может отправить материалы провайдеру модели. Возможны расходы, в том числе при запуске из очереди позже.';
const jevWarning = 'Автоподбор может передать описание задачи в Jev через OpenRouter и вызвать расходы.';

export function openJira(p, { call, sheet, back, openObject, pull }) {
  if (p.manifest.role !== 'owner') return;
  const path = '/projects/' + p.id + '/jira';
  const post = body => call(p, 'POST', path, body);
  const visible = box => box.isConnected && !box.closest('[inert]');
  const dialog = (title, items, onClose) => sheet(title, [h('div', {class:'worker-wizard'}, items)], { project:p, onClose });

  function setup() {
    return h('div', {class:'form'},
      info(h('strong', {}, 'Панель не подключена'), meta('Для работы с кодом подключите отдельную панель Jira AI Engineer. Совместные задачи нод проекта уже доступны без неё.')),
      ['localhost','127.0.0.1','[::1]'].includes(location.hostname) && h('div', {class:'worker-wizard'},
        h('h3', {}, 'На этом компьютере'),
        meta('Остановите локальный сервер «Замысла» и запустите оба приложения из каталога проекта.'),
        h('code', {class:'text context-memory'}, 'npm run jira:local -- ' + p.id)),
      h('h3', {}, 'Как подключить панель'),
      meta('Запустите ', outLink('https://github.com/Kotagiri0/jira-ai-engineer/blob/main/docs/FLEET.md', 'Jira AI Engineer'),
        ' и задайте на сервере «Замысла» три переменные окружения.'),
      h('code', {class:'text context-memory'}, 'ZAMYSEL_JAI_PROJECT_ID=' + p.id +
        '\nZAMYSEL_JAI_URL=<адрес панели>\nZAMYSEL_JAI_ADMIN_TOKEN=<токен панели>'),
      meta('Храните токен только на сервере. Перезапустите «Замысел» и обновите статус. Доступ к панели получит владелец проекта.'));
  }

  function panelButton(d, jobId) {
    if (!d.panelUrl) return jobId ? null : meta('Полное управление доступно на машине, где запущена панель.');
    const title = jobId ? 'Открыть в панели' : 'Полное управление';
    const target = new URL(d.panelUrl);
    if (!d.oneTime) {
      if (target.protocol !== 'https:') return null;
      if (jobId) target.hash = 'jobs/' + jobId;
      return h('a', {class:'btn', target:'_blank', rel:'noopener noreferrer', href:target.href}, icon('external'), title);
    }
    // Одноразовая ссылка запрашивается только после нажатия и не сохраняется в документе.
    return btn(title, async () => {
      const tab = window.open('about:blank', '_blank');
      if (!tab) return toast('Разрешите открывать новую вкладку для панели.');
      tab.opener = null;
      try {
        const { url } = await post({ action:'open', jobId });
        const link = new URL(url);
        if (!['http:', 'https:'].includes(link.protocol) || link.origin !== target.origin)
          throw Error('Адрес панели изменился. Обновите список нод.');
        tab.location.replace(link.href);
      } catch (e) { tab.close(); throw e; }
    }, '', 'external');
  }

  function actionSheet(title, body, label, request, onSuccess, kind = 'main') {
    const error = h('p', {role:'alert', class:'error'});
    const submit = btn(label, async () => {
      error.textContent = '';
      let result;
      try { result = await post(request()); }
      catch (e) {
        if (e.code !== 'GONE') error.textContent = e.message +
          (e.code === 'NETWORK' ? ' Проверьте очередь перед повтором.' : '');
        return;
      }
      if (!visible(submit)) return;
      await back();
      await onSuccess(result);
    }, kind);
    const clear = () => { error.textContent = ''; };
    dialog(title, h('div', { class:'form', oninput:clear, onchange:clear }, body, error, submit));
    return submit;
  }

  function start(d, refresh) {
    const mode = select('Режим запуска', [
      ['fixture', 'Пример с готовыми ответами'],
      ...(d.jiraConfigured ? [['jira', 'Задача из Jira']] : []),
      ['live', 'Пример с моделью'],
    ], render);
    const issue = h('input', {class:'input', placeholder:'PROJ-123', maxlength:64, autocomplete:'off', spellcheck:false});
    const options = h('div', {class:'form'});
    let scenario, node;
    const run = actionSheet('Новый запуск', [
      info(h('strong', {}, d.sourceRepository || 'Репозиторий панели'), meta('Сценарий задаёт исходный коммит и проверки. Запуск не публикует PR.')),
      field('Режим запуска', mode), !d.jiraConfigured && meta('Для задач по ключу подключите Jira Cloud в настройках панели.'), options,
    ], 'Поставить в очередь', () => {
      const req = { action:'submit', scenarioId:scenario.value, expectedSourceRepository:d.sourceRepository };
      if (mode.value === 'jira') {
        req.issueKey = issue.value.trim().toUpperCase();
        if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(req.issueKey)) throw Error('Укажите ключ задачи в формате PROJ-123.');
      }
      if (mode.value === 'live') Object.assign(req, {liveSample:true, nodeId:node.value});
      return req;
    }, ({id}) => { refresh(); browse(id); });

    function render() {
      const live = mode.value === 'live', jira = mode.value === 'jira';
      const scenarios = d.scenarios.filter(s => live ? s.id.startsWith('case-') : !jira || !s.id.startsWith('guard-'));
      const update = () => {
        const s = byId(scenarios, scenario.value);
        run.disabled = !s;
        if (!s) return details.replaceChildren(meta('На панели нет подходящих сценариев.'));
        const candidates = available(d, s, !live && !jira);
        node = select('Нода для модели', choices(candidates));
        run.disabled = live && !candidates.length;
        details.replaceChildren(info(h('strong', {}, s.title), meta(join(s.baseSha?.slice(0, 10), toolList(d, s.tools)))),
          ...[live && candidates.length ? field('Нода для модели', node) : null,
            !candidates.length && meta(live ? 'Подключите подходящую ноду с моделью.' : 'Задача будет ждать подходящую ноду.'),
            (live || jira) && meta(modelWarning), !live && d.jevConfigured && meta(jevWarning)].filter(Boolean));
      };
      const details = h('div', {class:'form'});
      scenario = select('Сценарий проверки', scenarios.map(s => [s.id, s.id]), update);
      options.replaceChildren(...(jira ? [field('Ключ задачи Jira', issue)] : []), field('Сценарий проверки', scenario), details);
      update();
    }
    render();
  }

  function dispatch(d, job, refresh) {
    const nodes = available(d, job, job.demo);
    const target = select('Нода', [['', 'Подобрать автоматически'], ...choices(nodes)]);
    actionSheet('Назначить ноду', [
      h('strong', {}, ticket(job)), field('Нода', target),
      !nodes.length && meta('Нет подходящих нод на связи. Задача останется в очереди до подключения.'),
      !job.demo && meta(modelWarning), d.jevConfigured && meta(jevWarning),
    ], 'Назначить', () => ({ action:'route', jobId:job.id, nodeId:target.value || undefined }), refresh);
  }

  function importJob(job) {
    const about = select('Связать с карточкой', [['', 'Без новой связи']]);
    const pages = h('div', {}), types = p.manifest.types.filter(t => ['startup', 'note', 'shared_context'].includes(t.type));
    const load = async cursor => {
      pages.replaceChildren(meta('Загружаем карточки…'));
      try {
        const page = await call(p, 'POST', '/query', {projectId:p.id, mode:'list', filters:{types:types.map(t => t.type)}, limit:100, cursor});
        for (const item of page.items) about.add(new Option(join(types.find(t => t.type === item.type)?.label, item.title), item.id));
        pages.replaceChildren(...(page.nextCursor ? [btn('Загрузить ещё карточки', () => load(page.nextCursor), 'quiet')] : []));
      } catch (e) { pages.replaceChildren(failure(e, () => load(cursor))); }
    };
    actionSheet('Задача в проекте', [h('strong', {}, ticket(job)),
      meta('Участники увидят название, репозиторий, ID, режим, сценарий, статус, проверки и имена файлов. Код и черновик останутся в панели. Повторный импорт обновит эту же задачу.'),
      field('Связать с карточкой', about), pages,
    ], 'Сохранить в проект', () => ({action:'import', jobId:job.id, aboutId:about.value || undefined}),
    ({objectId}) => { openObject(p, objectId); return pull(p); });
    if (types.length) load();
  }

  function artifact(job, kind, title) {
    const preview = btn(title, async () => {
      const { content } = await post({action:'artifact', jobId:job.id, kind});
      if (!visible(preview)) return;
      const ext = {draft:'md', patch:'patch', swebench:'json'}[kind], filename = 'jai-' + job.id + '.' + ext;
      dialog(title, [h('textarea', {class:'input worker-file', readonly:true, spellcheck:'false', 'aria-label':title, value:content}),
        btn('Скачать .' + ext, () => {
          const href = URL.createObjectURL(new Blob([content], {type:'text/plain;charset=utf-8'}));
          h('a', {href, download:filename}).click();
          setTimeout(() => URL.revokeObjectURL(href), 10_000);
        }, 'main', 'download')]);
    }, '', 'file');
    return preview;
  }

  function details(d, j, refresh) {
    if (!j) return meta('Панель не вернула сведения об этом запуске.');
    const name = id => byId(d.nodes, id)?.name || id;
    const checks = j.result?.checks ?? [], u = j.usage;
    return h('div', {class:'form'},
      info(badge(...states[j.status]), h('strong', {}, ticket(j)), meta(join(source(j), moment(j.createdAt), j.sourceRepository)),
        meta(join(name(j.nodeId) || 'Без ноды', j.model, j.scenarioId)), j.reason && h('p', {}, j.reason),
        !j.demo && u && meta(join((u.inputTokens + u.outputTokens).toLocaleString('ru') + ' токенов',
          u.usd == null ? 'Стоимость неизвестна' : (u.source === 'estimated' ? '≈ ' : '') + u.usd + ' USD'))),
      waiting(j) && group(btn('Назначить ноду', () => dispatch(d, j, refresh), '', 'route'),
        btn('Отменить запуск', () => actionSheet('Отмена запуска', [h('strong', {}, ticket(j)),
          meta('Задача будет снята с очереди Jira AI Engineer.')], 'Снять с очереди',
          () => ({action:'cancel', jobId:j.id}), refresh, 'danger'), 'danger')),
      j.interruptions?.length > 0 && [h('h3', {}, 'Передача между нодами'), list(j.interruptions.map(i =>
        row('history', name(i.nodeId), join(moment(i.endedAt), i.reason))))],
      j.progress?.length > 0 && [h('h3', {}, 'Ход работы'), list(j.progress.map(s =>
        row('history', s.title, join(moment(s.at), s.attempt > 1 && 'Попытка ' + s.attempt))))],
      checks.length > 0 && [h('h3', {}, 'Проверки · ' + checks.filter(c => c.status === 'verified').length + ' из ' + checks.length),
        list(checks.map(c => row(c.status === 'verified' ? 'done' : 'blocked', c.name,
          join(c.phase === 'before' ? 'До патча' : 'После патча', c.status === 'verified' ? 'Пройдена' : 'Ошибка'))))],
      j.result?.files?.length > 0 && info(h('strong', {}, 'Изменённые файлы'), meta(j.result.files.join(', ')),
        meta(join(j.result.branch, j.result.commit?.slice(0, 10)))),
      j.draft && group(artifact(j, 'patch', 'Патч'), artifact(j, 'draft', 'Черновик PR'),
        j.sourceRepository === 'eslint/eslint' && j.result?.baseSha && j.result?.patchDigest && artifact(j, 'swebench', 'SWE-bench')),
      group(btn('В проект', () => importJob(j), 'main', 'plus'), panelButton(d, j.id)));
  }

  function nodeInfo(d, n, refresh) {
    const tools = n.availableTools ?? n.tools, missing = n.tools.filter(t => !tools.includes(t));
    const jobs = d.jobs.filter(j => j.nodeId === n.id);
    actionSheet('Нода Jira AI Engineer', [
      info(h('strong', {}, n.name), meta(join(d.agentNames[n.agent], n.model, n.platform)),
        meta((n.availableTools ? 'Доступно · ' : 'В профиле · ') + toolList(d, tools)),
        missing.length > 0 && meta('Не хватает · ' + toolList(d, missing)), n.blocker && meta(n.blocker)),
      jobs.length > 0 && [h('h3', {}, 'Последние задачи'), list(jobs.slice(0, 5).map(j => jobRow(d, j)))],
      meta(n.paused ? 'Задачи из очереди могут запуститься сразу после возобновления. Для модели возможны расходы.'
        : 'Нода закончит текущую работу. Пока действует пауза, она не берёт новые задачи.'),
    ], n.paused ? 'Возобновить работу' : 'Поставить на паузу', () => ({action:'pause', nodeId:n.id}), refresh);
  }

  function jobRow(d, j) {
    const [label, state] = states[j.status];
    return row(state === 'unknown' ? 'history' : state, ticket(j), join(label, byId(d.nodes, j.nodeId)?.name,
      source(j), moment(j.createdAt)), () => browse(j.id));
  }

  function dashboard(d, refresh, filter) {
    const jobs = h('div', {class:'form'});
    const search = h('input', {class:'input', type:'search', placeholder:'Ключ, задача или нода', 'aria-label':'Поиск по запускам',
      value:filter.text, oninput:() => { filter.text = search.value; filter.limit = 10; draw(); }});
    function draw() {
      const rows = d.jobs.filter(j => join(ticket(j), byId(d.nodes, j.nodeId)?.name, j.model).toLowerCase().includes(filter.text.trim().toLowerCase()))
        .sort((a,b) => Number(active(b)) - Number(active(a)));
      jobs.replaceChildren(rows.length ? list(rows.slice(0, filter.limit).map(j => jobRow(d, j))) : meta('Нет подходящих запусков.'));
      if (rows.length > filter.limit) jobs.append(btn('Показать ещё', () => { filter.limit += 10; draw(); }, 'quiet'));
    }
    draw();
    return h('div', {class:'form'},
      info(h('strong', {}, d.sourceRepository || 'Репозиторий панели'),
        meta(join('Нод на связи ' + d.nodes.filter(n => n.online).length + ' из ' + d.nodes.length, 'Открытых задач ' + d.openJobs)),
        meta(join(d.jiraConfigured ? 'Jira Cloud подключена' : 'Jira Cloud не подключена', d.jevConfigured ? 'Автоподбор Jev' : 'Подбор по профилям'))),
      group(btn('Новый запуск', () => start(d, refresh), 'main', 'plus'), panelButton(d)),
      d.panelUrl && meta('В полной панели доступны настройка нод, репозиторий, аккаунты, лимиты и SWE-bench.',
        !d.oneTime && ' Для входа нужна отдельная авторизация.'),
      h('h3', {}, 'Ноды Jira AI Engineer'),
      d.nodes.length ? list(d.nodes.map(n => {
        const running = d.jobs.find(j => j.nodeId === n.id && j.status === 'running');
        const status = n.paused ? 'На паузе' : !n.paired ? 'Не подключена' : !n.online ? 'Нет связи' :
          running ? 'В работе' : n.blocker ? 'Недоступна' : n.waitingFor ? 'Занята' : 'Готова';
        return row('node', n.name, join(status, running?.ticket.key, d.agentNames[n.agent], n.model), () => nodeInfo(d, n, refresh));
      })) : meta('Добавьте и подключите ноды в полной панели.'),
      h('h3', {}, 'Запуски'), d.jobs.length > 0 ? [search, jobs] : meta('Запусков пока нет.'));
  }

  function browse(jobId) {
    let timer, turn = 0, last;
    const filter = {text:'', limit:10};
    const box = h('div', {class:'worker-wizard'}, skeleton(3));
    const editing = () => document.hidden || !visible(box) || box.querySelector('input:focus, [aria-busy="true"]');
    const refresh = async (auto = false) => {
      const seq = ++turn;
      clearTimeout(timer);
      try {
        if (auto && editing()) return;
        const d = await call(p, 'GET', path + (jobId ? '?job=' + jobId : ''));
        if (seq !== turn || !box.isConnected || (auto && editing())) return;
        const job = jobId && byId(d.jobs ?? [], jobId);
        const snapshot = JSON.stringify(jobId ? [d.configured, job, d.nodes] : d);
        if (snapshot === last) return;
        const next = !d.configured ? setup() : jobId ? details(d, job, () => refresh()) : dashboard(d, () => refresh(), filter);
        const focus = box.contains(document.activeElement) && document.activeElement.textContent;
        box.replaceChildren(next);
        if (focus) [...box.querySelectorAll('button,a')].find(el => el.textContent === focus)?.focus({preventScroll:true});
        last = snapshot;
      } catch (e) {
        if (seq !== turn || e.code === 'GONE') return;
        last = null;
        box.replaceChildren(failure(e, () => refresh()));
      } finally {
        if (seq === turn && box.isConnected) timer = setTimeout(() => refresh(true), 10_000);
      }
    };
    dialog(jobId ? 'Запуск Jira AI Engineer' : 'Jira AI Engineer', [box, btn('Обновить статус', () => refresh(), 'quiet', 'history')],
      () => { ++turn; clearTimeout(timer); });
    refresh();
  }
  browse();
}
