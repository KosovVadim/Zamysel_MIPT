import { automationOption, waitForAssistant, codeRow, mostDevice, mostPrompt, api, h, icon, copy, busy } from '/ui.js';
import { animateScene } from '/invite-motion.js';

const clients = [
  {
    name: 'ChatGPT',
    match: /chatgpt|openai/i,
    url: 'https://chatgpt.com/plugins',
    hint: 'В плагинах нажми «+» → Add custom MCP server. Вставь адрес и выбери OAuth.',
  },
  {
    name: 'Claude',
    match: /claude|anthropic/i,
    url: 'https://claude.ai/customize/connectors',
    hint: 'В разделе Connectors выбери Add custom connector и вставь адрес «Замысла».',
  },
  {
    name: 'Gemini',
    match: /gemini/i,
    hint: 'Если твоя версия Gemini поддерживает удалённые MCP-серверы с OAuth, добавь этот адрес в настройках подключения.',
  },
  {
    name: 'Другое',
    hint: 'Добавь этот адрес в настройках MCP своего ассистента и выбери вход через OAuth.',
  },
];

export function welcome(root, name, emblem, color, finish, projectId) {
  const panel = h('main', { class: 'welcome' });
  root.replaceChildren(panel);
  let client = clients[0],
    account,
    timer,
    revision = 0;
  const live = (id) => panel.isConnected && id === revision;
  const button = (label, onclick, cls = 'action') =>
    h('button', { class: cls, onclick }, label);
  const skip = () => button('Подключу позже', leave, 'later');
  function leave() {
    ++revision;
    clearTimeout(timer);
    finish();
  }
  function show(scene, title, description, controls, actions, back) {
    clearTimeout(timer);
    revision++;
    const heading = h('h1', { tabindex: -1 }, title);
    const help = h(
      'div',
      { id: 'inviteHelp', popover: 'auto' },
      h('strong', {}, 'Что такое Замысел?'),
      h(
        'p',
        {},
        'Здесь команда хранит задачи, файлы и решения по проекту «' +
          name +
          '».',
      ),
      h(
        'p',
        {},
        'Вас пригласили в команду. Подключите ассистента, чтобы спрашивать его о проекте прямо в чате. Можно продолжить и без него.',
      ),
    );
    const header = h(
      'header',
      {},
      h(
        'button',
        { 'aria-label': 'Назад', onclick: back || leave },
        icon('back'),
      ),
      h(
        'button',
        { 'aria-label': 'О Замысле', popovertarget: 'inviteHelp' },
        '?',
      ),
      help,
    );
    panel.classList.toggle('choosing', scene === 0);
    panel.replaceChildren(
      header,
      scene === 0
        ? h('section', {}, heading, animateScene(scene, emblem, color))
        : h(
            'section',
            {},
            animateScene(scene, emblem, color),
            heading,
            h('p', {}, description),
            controls,
          ),
      h('footer', {}, actions),
    );
    panel.scrollTop = 0;
    heading.focus({ preventScroll: true });
  }
  function intro() {
    const choices = clients.map((c) =>
      button(
        [c.name, h('span', { 'aria-hidden': 'true' })],
        (e) =>
          busy(e.currentTarget, () => {
            client = c;
            return load();
          }),
        'choice',
      ),
    );
    show(0, 'Выбери ассистента', null, null, [
      choices,
      skip(),
    ], projectId ? viaLink : leave);
  }
  function viaLink() {
    const status = h('small', {role:'status'});
    const field = h('textarea', { class: 'mostPrompt', readonly: true, rows: 4, hidden: true, value: '', 'aria-label': 'Запрос для ассистента' });
    const copyPrompt = button('Скопировать запрос', async () => {
      if (!field.hidden) return enterCode();
      copyPrompt.disabled = true;
      let prompt;
      try { prompt = await mostPrompt(projectId); }
      catch (e) { status.textContent = e.message; return; }
      finally { copyPrompt.disabled = false; }
      if (!copyPrompt.isConnected) return;
      field.value = prompt;
      if (await copy(prompt)) {
        if (copyPrompt.isConnected) enterCode();
      } else {
        field.hidden = false;
        field.select();
        copyPrompt.textContent = 'Я скопировал запрос';
      }
    });
    show(1, 'Подключить ассистента',
      'Скопируй запрос и отправь его в чат с ассистентом, чтобы подключить его к проекту «' + name + '».',
      [field,status], [copyPrompt, button('Подключить через MCP', intro, 'manualMcp'), skip()], leave);
  }
  async function waitForRead(pairingId) {
    const open = button('Открыть проект', leave, 'later');
    show(2, 'Ждём ассистента', 'Напиши ассистенту «Ввёл код», чтобы он открыл вторую ссылку.', null, open);
    const step = revision;
    let state;
    try { state = await waitForAssistant(projectId, pairingId, () => live(step)); }
    catch { state = 'offline'; }
    if (!live(step)) return;
    if (state === 'connected') {
      show(3, 'Ассистент подключён', 'Он получил данные проекта. Отключить его можно в меню проекта.',
        null, button('Открыть проект', leave));
    } else if (state === 'expired') {
      show(2, 'Доступ закрыт', 'Получи новый код в чате.', null, [button('Подключить заново', viaLink), skip()]);
    } else {
      show(2, 'Пока нет подтверждения', state === 'offline' ? 'Проверь соединение и попробуй ещё раз.' :
        'Попроси ассистента открыть вторую ссылку из запроса и показать задачи.',
        null, [button('Проверить ещё раз', () => waitForRead(pairingId)), open]);
    }
  }
  function enterCode() {
    const automation=automationOption();
    const field = h('input', { class: 'mostCode', inputmode: 'numeric', maxlength: 8,
      autocomplete: 'one-time-code', placeholder: '8 цифр', 'aria-label': 'Код ассистента' });
    const status = h('small', { role: 'status' });
    const approve = button('Разрешить доступ', async () => {
      if (!/^[0-9]{8}$/.test(field.value)) {
        status.textContent = 'Введи 8 цифр из своего чата.';
        return;
      }
      approve.disabled = field.readOnly = true;
      field.blur();
      try {
        const {pairingId} = await mostDevice(projectId, 'approve', field.value, automation.input.checked);
        if (approve.isConnected) waitForRead(pairingId);
      } catch (e) {
        status.textContent = e.message;
        approve.disabled = field.readOnly = false;
        field.select();
      }
    });
    const row = codeRow(field);
    approve.disabled = true;
    field.oninput = () => {
      status.textContent = '';
      approve.disabled = field.value.length !== 8;
    };
    field.onkeydown = e => { if (e.key === 'Enter') approve.click(); };
    show(2, 'Введи код из чата',
      'Вставь 8 цифр из ответа ассистента.',
      [row, automation.label, status], [approve, skip()], viaLink);
  }
  async function load() {
    const id = revision;
    try {
      account = await api('GET', '/me');
      if (live(id)) setup();
    } catch {
      if (live(id))
        error(
          'Не удалось получить адрес сервера. Проверь интернет и попробуй ещё раз.',
        );
    }
  }
  function setup() {
    const input = h('input', {
      'aria-label': 'Адрес сервера',
      value: account.mcpUrl,
      readonly: true,
      onclick: (e) => e.target.select(),
    });
    const copyButton = h(
      'button',
      {
        'aria-label': 'Скопировать адрес',
        onclick: async () => {
          if (await copy(input.value)) {
            copyButton.replaceChildren(icon('check'));
            copyButton.setAttribute('aria-label', 'Скопировано');
            status.textContent = 'Адрес скопирован';
          } else {
            input.focus();
            input.select();
            status.textContent = 'Скопируй выделенный адрес вручную';
          }
        },
      },
      icon('copy'),
    );
    const status = h('small', { role: 'status' });
    const connected =
      client.match &&
      account.connections.find((c) => client.match.test(c.name));
    const next = connected
      ? button('Проверить подключение', () => wait(true))
      : client.url
        ? h(
            'a',
            {
              class: 'action',
              href: client.url,
              target: '_blank',
              rel: 'noopener noreferrer',
              onclick: () => wait(false),
            },
            'Открыть ' + client.name,
          )
        : button('Я добавил адрес', () => wait(false));
    show(
      1,
      client.name === 'Другое'
        ? 'Подключение ассистента'
        : 'Подключение ' + client.name,
      connected
        ? 'У этого ассистента уже есть доступ к твоим проектам.'
        : client.hint,
      [
        !connected && h('div', { class: 'welcomeAddress' }, input, copyButton),
        status,
      ],
      [next,skip()],
      intro,
    );
  }
  function wait(existing) {
    const until = Date.now() + 120000;
    const previous = new Set(account.connections.map((c) => c.id));
    let checking = false;
    async function check(manual) {
      if (checking || !live(id)) return;
      clearTimeout(timer);
      checking = true;
      try {
        const result = await api('GET', '/me');
        if (!live(id)) return;
        const connection = result.connections.find((c) =>
          client.match ? client.match.test(c.name) : !previous.has(c.id),
        );
        if (connection)
          return success(client.match ? client.name : connection.name);
        if (manual || Date.now() > until)
          return error(
            'Подключение пока не найдено. Проверь адрес и подтверди доступ в том же браузере.',
          );
      } catch {
        if (live(id) && (manual || Date.now() > until))
          return error(
            'Не удалось проверить подключение. Проверь интернет и попробуй ещё раз.',
          );
      } finally {
        checking = false;
      }
      if (live(id)) timer = setTimeout(() => check(false), 2500);
    }
    show(
      2,
      'Ждём подключения',
      'Подтверди доступ в том же браузере и вернись сюда. Мы проверим подключение автоматически.',
      null,
      [
        button('Проверить сейчас', (e) =>
          busy(e.currentTarget, () => check(true)),
        ),
        skip(),
      ],
      setup,
    );
    const id = revision;
    check(existing);
  }
  function error(message) {
    show(
      4,
      'Не удалось подключиться',
      message,
      null,
      [
        button('Попробовать ещё раз', (e) => busy(e.currentTarget, load)),
        skip(),
      ],
      intro,
    );
  }
  function success(label) {
    const watch = label === 'ChatGPT' && projectId;
    const prompt = 'В Физтех.Замысле следи за изменениями сроков моих задач в проекте ' + projectId +
      '. Когда коллега меняет срок, прочитай задачу и сообщи мне название и актуальный срок. Ничего не меняй.';
    const details = h('details', {class:'deadlineWatch'},
      h('summary', {}, 'Как получать изменения сроков?'),
      h('p', {}, 'Вставь запрос в ChatGPT на компьютере и подтверди подписку, если она доступна.'),
      h('textarea', {readOnly:true, rows:5, value:prompt, 'aria-label':'Запрос для ChatGPT', onclick:e=>e.target.select()}),
      button('Скопировать запрос', async e=>{
        const target=e.currentTarget;
        if(await copy(prompt)) target.textContent='Скопировано';
        else details.querySelector('textarea').select();
      }, 'later'));
    show(
      3,
      label + ' подключён',
      'Спроси в чате с ассистентом, что изменилось в проекте «' +
        name +
        '» за неделю.',
      watch ? details : null,
      button('Открыть проект', leave),
    );
  }
  if (projectId) viaLink(); else intro();
}
