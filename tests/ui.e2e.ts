// Интерфейс в настоящем Chromium на 360 и 430 px: навигация, слои, конфликт, отзыв доступа, запоздалые ответы.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { serve } from '@hono/node-server';
import { chromium, webkit, type Browser, type Page } from 'playwright';
import { PEOPLE, seedDemo } from '../demo/seed.ts';
import { createApp } from '../src/app.ts';
import { operation } from '../src/contract.ts';
import { migrate, openDatabase } from '../src/db.ts';
import { localEmbedder } from '../src/embeddings.ts';

type World = { app: Awaited<ReturnType<typeof createApp>>; origin: string; demo: Awaited<ReturnType<typeof seedDemo>>; passwords: Record<string, string>; stop: () => Promise<void> };
let browser: Browser;
let pointer = true;
before(async () => {
  browser = await (process.env.UI_BROWSER === 'webkit' ? webkit : chromium).launch();
  // Некоторые сборки WebKit на новых macOS не принимают мышь даже на пустой странице. Тогда нажимаем программно и говорим об этом.
  const page = await browser.newPage(); await page.setContent('<button>проба</button>');
  pointer = await page.click('button', { timeout: 1500 }).then(() => true, () => false); await page.close();
  if (!pointer) console.log('# сборка браузера не принимает указатель: нажатия программные');
});
after(() => browser?.close());

/** Отдельный сервер и база на каждый тест, поэтому тесты идут одновременно и не мешают друг другу. */
async function world(): Promise<World> {
  let app: World['app'];
  const dir = await mkdtemp(join(tmpdir(), 'zamysel-ui-')), db = await openDatabase({ url: undefined }); await migrate(db);
  const server: any = serve({ fetch: (r: Request) => app.fetch(r), port: 0, hostname: '127.0.0.1' });
  await new Promise(done => server.listening ? done(null) : server.once('listening', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  app = await createApp({ db, publicUrl: origin, secret: 'k', filesDir: join(dir, 'files'), embedder: await localEmbedder('.models').catch(() => null) });
  const demo = await seedDemo(app, dir), passwords = JSON.parse(await readFile(demo.accountsFile, 'utf8'));
  return { app, origin, demo, passwords, stop: async () => { server.closeAllConnections(); await new Promise(d => server.close(d)); await app.files.stop(); await db.close(); await rm(dir, { recursive: true, force: true }); } };
}
async function phone(w: World, who: keyof typeof PEOPLE | null, width = 360, height = 740) {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, locale: 'ru-RU', baseURL: w.origin }), page = await context.newPage(), errors: string[] = [];
  page.setDefaultTimeout(8000);
  if (!pointer) page.click = async selector => { const target = page.locator(selector).first(); await target.waitFor(); await target.evaluate(e => (e as HTMLElement).click()); };
  page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  if (who) { await page.goto('/?login=1'); await page.fill('[name=login]', PEOPLE[who].login); await page.fill('[name=password]', w.passwords[PEOPLE[who].login]); await page.click('button:has-text("Войти")'); await page.waitForSelector(width >= 960 ? '.hub .projectList button' : '.tile'); }
  return { page, errors, context };
}
const openProject = async (page:Page,name='ОСП МФТИ')=>{ await page.click('.tile:has-text("'+name+'")');await page.waitForSelector('.roster button'); };
const view = async (page:Page,name:string)=>{ await page.click('.segments [aria-label="'+name+'"]');await page.waitForSelector('.roster, .records, .middle .notice'); };
const change = (w: World, who: 'anna' | 'boris', op: object) => w.app.graph.mutate(w.demo.ctx[who], w.demo.projectId, [operation.parse({ requestId: randomUUID(), ...op })], 't');
const task = async (w: World, title: string) => (await w.app.graph.list(w.demo.ctx.anna, { mode: 'list', projectId: w.demo.projectId, filters: { types: ['task'] } })).items.find(i => i.title.includes(title))!;
const back = async (page: Page) => { await page.goBack(); await page.waitForTimeout(220); };
/** Кнопки и ссылки не меньше 44 px, ничего не шире экрана. */
async function sound(page: Page, where: string) {
  await page.waitForTimeout(460);
  const bad = await page.evaluate(() => {
    const live = (e: Element) => !e.closest('[inert]') && e.getClientRects().length > 0, name = (e: Element) => (e.getAttribute('aria-label') || e.textContent || e.tagName).trim().slice(0, 40);
    const targets = [...document.querySelectorAll('button, a.row, a.tile, select, input:not([type=checkbox])')].filter(live);
    return { small: targets.filter(e => { const r = e.getBoundingClientRect(); return r.height < 43.5 || r.width < 43.5; }).map(name), nameless: targets.filter(e => e.tagName === 'BUTTON' && !name(e)).length,
      wide: [...document.querySelectorAll('.screen, .column, .sheet, .row, .bar')].filter(live).filter(e => !e.closest('.records') && e.getBoundingClientRect().right > innerWidth + 1).map(e => e.className) };
  });
  assert.deepEqual(bad, { small: [], nameless: 0, wide: [] }, where);
}

describe('интерфейс', { concurrency: 4 }, () => {
  test('гостевой запуск и отдельный вход', async () => {
    const w = await world();
    try {
      const { page, context, errors } = await phone(w, null);
      try {
        const visitor = await phone(w, null);
        await visitor.page.goto('/');
        await visitor.page.waitForSelector('.zero');
        assert.equal(await visitor.page.locator('[name=login]').count(), 0);
        await visitor.context.close();
        await page.goto('/?signup=1');
        await page.waitForSelector('form[aria-label="Регистрация"] [name=name]');
        await page.goto('/#/p/' + w.demo.projectId + '/nodes');
        await page.waitForSelector('form[aria-label="Вход"] [name=login]');
        assert.equal((await context.cookies()).some(c => c.name === 'zamysel_session'), false);
        await page.goto('/?login=1');
        await page.click('button:text-is("Регистрация")');
        await page.fill('[name=name]', 'Новый пользователь');
        await page.fill('[name=login]', 'signup-ui');
        await page.fill('[name=password]', 'длинный-пароль');
        await page.click('button:text-is("Создать учётную запись")');
        await page.waitForSelector('button:text-is("Новый проект")');
        assert.equal(await page.locator('.tile').count(), 0);
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    } finally { await w.stop(); }
  });

  test('Меню проекта и работа с нодой по прямой ссылке', async () => {
    const w = await world();
    try {
      const { page, errors } = await phone(w, 'anna', 1366, 920);
      await page.click('.hub .projectList button:has-text("ОСП МФТИ")');
      await page.waitForSelector('.segments [aria-current]');
      await page.click('.room .projectList button[aria-current]');
      await page.waitForSelector('.popover');
      assert.doesNotMatch(await page.innerText('.popover'), /Ноды|Память|Канбан|Граф знаний/);
      await back(page);
      const { results: [node] } = await change(w, 'anna', {op:'create',object:{type:'node',title:'Фронтенд',fields:{agent:'Codex',memory:'Дизайн согласован'}}});
      assert.ok(node.ok);
      const url = '/#/p/'+w.demo.projectId+'/o/'+node.objectId;
      await page.goto(url);
      const create = page.locator('.sheet form');
      await page.waitForSelector('.card h1:text-is("Фронтенд")');
      await page.click('button:text-is("Связать с контекстом")');
      await page.fill('[aria-label="Найти материал"]', 'Мария Орлова');
      await page.click('[role=dialog] button:text-is("Найти")');
      await page.click('[role=dialog] button:has-text("Мария Орлова")');
      await page.waitForSelector('.card a:has-text("Мария Орлова")');
      await page.click('.card button:text-is("Граф знаний")');
      await page.waitForSelector('.knowledge-sheet button:has-text("Мария Орлова")');
      await page.waitForSelector('.knowledge-sheet button:has-text("Правила работы ОСП")');
      const graph = page.locator('.knowledge-sheet');
      const zoom = graph.locator('output');
      await page.waitForSelector('.knowledge-sheet output:has-text("%")');
      const initialScale = await zoom.innerText();
      await page.click('[aria-label="Приблизить"]');
      await page.waitForFunction(value => document.querySelector('.knowledge-sheet output')?.textContent !== value, initialScale);
      await page.click('[aria-label="Вместить граф"]');
      await page.waitForFunction(value => document.querySelector('.knowledge-sheet output')?.textContent === value, initialScale);
      const material = graph.locator('button:has-text("Мария Орлова")');
      if (pointer) {
        const before = (await material.boundingBox())!;
        await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
        await page.mouse.down();
        await page.mouse.move(before.x + before.width / 2 + 30, before.y + before.height / 2, { steps: 4 });
        await page.mouse.up();
        await page.waitForFunction(x => document.querySelector('.graph-node[aria-label$="Мария Орлова"]')!.getBoundingClientRect().x > x + 20, before.x);
      }
      await page.click('.knowledge-sheet button:has-text("Мария Орлова")');
      await page.waitForSelector('.card h1:text-is("Мария Орлова")');
      await back(page);
      await back(page);
      await page.click('.card button:text-is("Контекст ноды")');
      await page.waitForSelector('.sheet[aria-label="Контекст ноды"] button:has-text("Правила работы ОСП")');
      assert.match(await page.innerText('.sheet[aria-label="Контекст ноды"]'), /Мария Орлова/);
      assert.match(await page.innerText('.sheet[aria-label="Контекст ноды"]'), /Дизайн согласован/);
      await back(page);
      await page.click('.card [aria-label^="Убрать связь"]');
      await page.waitForSelector('.card a:has-text("Мария Орлова")', {state:'detached'});
      await page.click('button:text-is("Сохранить как шаблон")');
      await create.locator('[name=title]').fill('Профиль команды');
      await create.locator('button:text-is("Создать")').click();
      await back(page);
      await page.setViewportSize({ width: 360, height: 760 });
      await page.goto(url);
      await page.reload();
      await page.waitForSelector('.card h1:text-is("Фронтенд")');
      await sound(page, 'ноды');
      await page.waitForSelector('.card h1:text-is("Фронтенд")');
      await page.click('.card button:text-is("На паузу")');
      await page.waitForSelector('.card button:text-is("Возобновить")');
      await back(page);
      assert.deepEqual(errors, []);
    } finally { await w.stop(); }
  });

  test('связанный контекст задачи сохраняется и попадает в сводку для коллеги', async () => {
    const w = await world();
    try {
      const { page, context } = await phone(w, 'anna');
      try {
        const entry = await task(w, 'Провести первую встречу');
        await page.goto(`/#/p/${w.demo.projectId}/o/${entry.id}`);
        await page.click('button:has-text("Прикрепить материал")');
        await page.fill('[aria-label="Найти контекст задачи"]', 'Мария Орлова');
        await page.click('[role=dialog] button:has-text("Найти")');
        await page.click('[role=dialog] button:has-text("Мария Орлова")');
        await page.waitForSelector('.card a:has-text("Мария Орлова")');
        const linked = await w.app.graph.get(w.demo.ctx.boris, w.demo.projectId, entry.id);
        const expert = linked.links.find(link => link.title === 'Мария Орлова');
        assert.ok(expert);
        await page.click('button:has-text("Передать задачу")');
        const summary = await page.inputValue('[aria-label="Сводка задачи"]');
        assert.ok(summary.includes(`${w.origin}/#/p/${w.demo.projectId}/o/${expert.toId}`));
        assert.match(summary, /Статус: Готово/);
      } finally { await context.close(); }
    } finally { await w.stop(); }
  });
  for (const width of [360, 430]) test(`A12: навигация и слои, ${width} px`, async () => {
    const w = await world();
    try {
      const { page, errors } = await phone(w, 'anna', width, width === 360 ? 740 : 932);
      await page.waitForSelector('.dock .new');
      const [a, b] = await page.$$eval('.mosaic > :is(.tile, .addTile)', els => els.slice(0, 2).map(e => { const r = e.getBoundingClientRect(); return { y: r.y, ratio: r.width / r.height }; })); assert.equal(a.y, b.y, 'две плитки в ряд'); assert.ok(Math.abs(a.ratio - 525/379) < 0.02, 'пропорции макета');
      await sound(page, 'проекты');
      await page.click('[aria-label="Настройки"]');await page.waitForSelector('.settings');await sound(page,'настройки');await back(page);

      await page.click('[aria-label="Поиск по всем проектам"]'); await page.fill('.finder input', 'первые покупатели'); await page.waitForSelector('main .row');
      assert.match(await page.textContent('main .row .meta') ?? '', /ОСП МФТИ/); await sound(page, 'общий поиск');
      await page.click('main .row'); await page.waitForSelector('.card h1'); await back(page); assert.equal(await page.inputValue('.finder input'), 'первые покупатели', 'возврат в результаты'); await back(page);

      await openProject(page);
      assert.equal(await page.getAttribute('.segments [aria-current]','aria-label'),'Люди');
      assert.ok(await page.$eval('.hub .dock', e => !!e.closest('[inert]')), 'общая навигация закрыта');
      await page.waitForTimeout(450);
      assert.ok(await page.$eval('.room .dock',e=>innerHeight-e.getBoundingClientRect().bottom<20));
      await page.waitForSelector('[aria-label="Пригласить участника"]');await view(page,'Вики');
      await sound(page, 'вики');
      await view(page,'Задачи');await sound(page,'задачи');

      // Поиск по всему проекту сохраняет вкладку.
      await page.click('[aria-label="Поиск в проекте"]');
      await page.fill('.room .finder input', 'Кто поможет найти первых покупателей?'); await page.waitForSelector('.found .row'); assert.match(await page.textContent('.found') ?? '', /Мария Орлова/); await sound(page, 'поиск');
      await page.click('.found .row:has-text("Мария Орлова")'); await page.waitForSelector('.card h1'); await sound(page, 'карточка'); await back(page); assert.ok(await page.isVisible('.found .row'), 'сначала закрылась карточка');
      await page.click('[aria-label="Очистить поиск"]');await page.waitForSelector('.found',{state:'hidden'});await page.waitForSelector('.records');

      await page.click('[aria-label="Меню проекта"]');await page.waitForTimeout(450);await page.click('[aria-label="История проекта"]'); await page.waitForSelector('.log .row');
      await page.locator('.sheet:has(.log)').evaluate(async sheet => {
        await Promise.all(sheet.getAnimations().map(animation => animation.finished));
      });
      assert.ok(await page.$eval('.sheet', e => { const r = e.getBoundingClientRect(); return Math.abs(r.bottom - innerHeight) < 20 && r.top > 0; }), 'история снизу поверх экрана'); await sound(page, 'история');
      await page.click('.log a.row'); await page.waitForSelector('.card h1'); await back(page); assert.ok(await page.isVisible('.log'), 'назад в историю'); await back(page); assert.equal(await page.$('.log'), null); assert.ok(await page.isVisible('.records'));
      await page.click('.records .row'); await page.waitForSelector('.choices'); await page.click('[aria-label=Изменить]'); await page.waitForSelector('form.column'); await sound(page, 'форма');

      // Клавиатура: видимая область сжалась, поле осталось на экране.
      await back(page); await back(page); await page.setViewportSize({ width, height: 380 }); await page.click('[aria-label="Поиск в проекте"]');await page.waitForTimeout(450); assert.ok(await page.$eval('.room .finder input', e => e.getBoundingClientRect().bottom <= innerHeight));
      await page.setViewportSize({ width, height: 740 }); await back(page); await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; }); await sound(page, 'текст 200%'); await page.evaluate(() => { document.documentElement.style.fontSize = ''; });

      await page.reload();await page.waitForSelector('.records');assert.equal(await page.getAttribute('.segments [aria-current]','aria-label'),'Задачи');
      await page.click('[aria-label="К проектам"]'); await page.waitForFunction(() => !document.querySelector('.hub .dock')!.closest('[inert]')); assert.equal(await page.$('.records'), null);
      assert.deepEqual(errors, []);
    } finally { await w.stop(); }
  });

  test('A07 и A11: статус с телефона, дельта у коллеги, отзыв доступа очищает экран', async () => {
    const w = await world();
    try {
      const boris = await phone(w, 'boris'), anna = await phone(w, 'anna');
      await openProject(boris.page); assert.equal(await boris.page.$('[aria-label="Пригласить участника"]'), null, 'плюса у участника нет');
      await openProject(anna.page); await view(anna.page, 'Задачи'); await view(boris.page, 'Задачи');
      await boris.page.click('.row:has-text("Собрать примеры")'); await boris.page.click('.choice:has-text("В работе")'); await boris.page.waitForSelector('.choice[aria-pressed=true]:has-text("В работе")');
      await anna.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // возвращение в приложение
      await anna.page.waitForSelector('.records section[aria-label="В работе"] .row:has-text("Собрать примеры")');
      await anna.page.click('[aria-label="Меню проекта"]');await anna.page.waitForTimeout(450);await anna.page.click('[aria-label="История проекта"]'); const first = await anna.page.textContent('.log li') ?? ''; assert.match(first, /Борис Климов.*К работе → В работе/); await back(anna.page);

      await view(anna.page,'Люди');      await anna.page.click('.roster button[aria-label^="Борис"]'); await anna.page.click('.sheet .danger'); await anna.page.click('.sheet[aria-label="Отозвать доступ?"] .danger'); await anna.page.waitForFunction(() => document.querySelectorAll('.roster li button').length === 1);
      await boris.page.click('.choice:has-text("Готово")'); await boris.page.waitForSelector('.zero');
      assert.ok(!/Собрать примеры|БиоСенсор|Анна Лебедева/.test(await boris.page.textContent('#app') ?? ''), 'данные закрытого проекта убраны');
      assert.equal((await task(w, 'Собрать примеры')).fields.status, 'doing', 'запись после отзыва не прошла');
      assert.deepEqual([...anna.errors, ...boris.errors], []);
    } finally { await w.stop(); }
  });

  test('A08: конфликт сохраняет ввод и показывает спорное значение; потерянный ответ не создаёт дубль', async () => {
    const w = await world();
    try {
      const { page, errors } = await phone(w, 'anna'), t = await task(w, 'Собрать примеры'); await openProject(page); await view(page, 'Задачи');
      await page.click('.row:has-text("Собрать примеры")'); await page.click('[aria-label=Изменить]'); await page.fill('form.column [name=description]', 'Мой вариант');
      await back(page); await page.click('[aria-label=Изменить]'); assert.equal(await page.inputValue('form.column [name=description]'), 'Мой вариант', 'черновик не потерян');
      await change(w, 'boris', { op: 'patch', objectId: t.id, baseVersion: t.version, patch: { fields: { description: 'Вариант коллеги', dueDate: '2027-03-01' } } });
      await page.click('button:has-text("Сохранить")'); await page.waitForSelector('.dispute:not([hidden])'); assert.match(await page.textContent('.dispute:not([hidden])') ?? '', /Вариант коллеги/); assert.equal(await page.inputValue('form.column [name=description]'), 'Мой вариант');
      await sound(page, 'конфликт');
      await page.click('button:has-text("Сохранить")'); await page.waitForSelector('form.column', { state: 'detached' });
      const now = (await w.app.graph.get(w.demo.ctx.anna, w.demo.projectId, t.id)).fields; assert.deepEqual([now.description, now.dueDate], ['Мой вариант', '2027-03-01'], 'чужой срок уцелел');

      await back(page); await page.click('.toolbar button'); await page.fill('.taskComposer [name=title]', 'Созвон с лабораторией');
      assert.equal(await page.locator('.taskComposer .input:visible').count(), 1);
      await page.click('.taskComposer .creation-details:not(.taskAttachment) > summary');
      await page.waitForSelector('.taskComposer [name=dueDate]');
      await page.click('.taskComposer .creation-details:not(.taskAttachment) > summary');
      await page.evaluate(() => { document.getElementById('toast')!.textContent = ''; }); // уведомление о прошлом, настоящем сохранении
      let lost = false; await page.route('**/mutations', async r => { if (lost) return r.continue(); lost = true; await r.fetch(); await r.abort(); }); // сервер сохранил, ответ потерян
      await page.click('button:has-text("Создать")'); await page.waitForSelector('.form .error:has-text("Нет связи")'); assert.doesNotMatch(await page.textContent('#toast') ?? '', /Сохранено/);
      await page.click('button:has-text("Создать")'); await page.waitForSelector('.card h1:has-text("Созвон с лабораторией")');
      const all = await w.app.graph.list(w.demo.ctx.anna, { mode: 'list', projectId: w.demo.projectId, filters: { types: ['task'] } }); assert.equal(all.items.filter(i => i.title === 'Созвон с лабораторией').length, 1);
      assert.deepEqual(errors, []);
    } finally { await w.stop(); }
  });

  test('запоздалый ответ, ошибка с повтором, пустой проект и недоверенная разметка', async () => {
    const w = await world();
    try {
      const other = await w.app.createProject(w.demo.ctx.anna, { name: 'Пустой', preset: 'osp', requestId: 'empty' }), { page, errors } = await phone(w, 'anna');
      let release = () => {}; const gate = new Promise<void>(r => { release = r; });
      await page.route('**/query', async r => { if (r.request().postDataJSON().projectId === w.demo.projectId) await gate; await r.continue().catch(() => {}); });
      await page.click('.tile:has-text("ОСП МФТИ")'); await page.waitForSelector('.roster button'); await page.click('.segments [aria-label="Вики"]');await back(page); await openProject(page, 'Пустой'); await view(page,"Вики");release(); await page.waitForTimeout(500);
      assert.ok(await page.isVisible('.notice:has-text("Здесь пока пусто")')); assert.ok(!(await page.textContent('#app') ?? '').includes('Выход к заказчику'), 'ответ прошлого проекта не попал на экран');
      await page.click('[aria-label="Поиск в проекте"]');      await page.fill('.room .finder input', 'что угодно'); await page.waitForSelector('.found .notice:has-text("Ничего не нашлось")'); await page.click('[aria-label="Очистить поиск"]'); await page.unroute('**/query');

      await page.route('**/query', r => r.abort()); await view(page, 'Задачи').catch(() => {}); await page.waitForSelector('.notice:has-text("Не получилось загрузить")'); await page.unroute('**/query'); await page.click('.notice button:has-text("Повторить")'); await page.waitForSelector('.notice:has-text("Здесь пока пусто")');

      const evil = '# Заголовок\n<img src=x onerror="window.pwned=1"> [ссылка](javascript:window.pwned=1) **<script>window.pwned=1</script>** [сайт](https://example.org/a)';
      const { results: [r] } = await w.app.graph.mutate(w.demo.ctx.anna, other.id, [operation.parse({ requestId: 'x', op: 'create', object: { type: 'note', title: '<b>Проверка</b>', fields: { body: evil } } })], 't'); assert.ok(r.ok);
      await page.goto(`/#/p/${other.id}/o/${r.objectId}`); await page.waitForSelector('.prose'); // прямая ссылка на объект
      assert.equal(await page.textContent('.card h1'), '<b>Проверка</b>'); assert.equal(await page.$('.prose img, .prose script'), null); assert.deepEqual(await page.$$eval('.prose a', els => els.map(e => e.getAttribute('href'))), ['https://example.org/a']); assert.equal(await page.evaluate(() => (window as any).pwned), undefined);
      const ms = await page.evaluate(async path => { const { markdown } = await import(path), t = performance.now(); markdown('['.repeat(190_000)); return performance.now() - t; }, '/ui.js'); assert.ok(ms < 1500, `разметка разбиралась ${Math.round(ms)} мс`);
      await page.goto(`/#/p/${w.demo.closedProjectId}`); await page.waitForSelector('.tile'); assert.ok(!(await page.textContent('#app') ?? '').includes('Закрыт'), 'чужой проект по ссылке не открывается');
      assert.deepEqual(errors, []);
    } finally { await w.stop(); }
  });

  test('приглашение, регистрация, файл без текста и подключение ассистента', async () => {
    const w = await world();
    try {
      const anna = await phone(w, 'anna'); await openProject(anna.page); await anna.page.click('[aria-label="Пригласить участника"]'); await anna.page.waitForSelector('.compact button.action:enabled'); const url = await anna.page.inputValue('[aria-label="Ссылка-приглашение"]'); await sound(anna.page, 'приглашение');
      const guest = await phone(w, null); await guest.page.goto(url);
      await guest.page.waitForSelector('.manualMcp');
      assert.equal(await guest.page.locator('.welcome .choice').count(),0);
      await sound(guest.page, 'онбординг');
      await guest.page.click('[aria-label="О Замысле"]');
      await guest.page.waitForSelector('#inviteHelp');
      await guest.page.keyboard.press('Escape');
      await guest.page.click('.manualMcp');
      for(const label of ['ChatGPT','Claude','Gemini','Другое']){
        await guest.page.click('.choice:text-is("'+label+'")');
        assert.equal(await guest.page.inputValue('.welcomeAddress input'), w.origin + '/mcp');
        if(label!=='Другое') await guest.page.click('.welcome header button');
      }
      await guest.page.click('.welcome .action');
      await guest.page.waitForSelector('h1:has-text("Ждём подключения")');
      await sound(guest.page, 'ожидание');
      await guest.page.click('.welcome .action');
      await guest.page.waitForSelector('h1:has-text("Не удалось подключиться")');
      await guest.page.click('.welcome .action');
      await guest.page.waitForSelector('.welcomeAddress');
      await guest.page.click('.welcome .later');
      await guest.page.waitForSelector('.roster'); assert.ok(!guest.page.url().includes('invite'), 'секрет убран из адреса'); await sound(guest.page, 'гостевой вход');
      await guest.page.waitForSelector('.roster li:nth-child(3) button'); assert.equal(await guest.page.$('[aria-label="Пригласить участника"]'), null);
      await back(anna.page);await anna.page.click('[aria-label="Меню проекта"]');await anna.page.waitForTimeout(450);await anna.page.click('.popover button:has-text("Отозвать")');await anna.page.click('.sheet .danger');await anna.page.waitForSelector('.sheet',{state:'detached'});
      await view(guest.page,'Вики');      const late = await phone(w, null); await late.page.goto(url); await late.page.waitForSelector('h1:has-text("Приглашение не открылось")');

      await guest.page.click('.toolbar button'); await guest.page.click('.sheet .row:has-text("Файл")'); await guest.page.setInputFiles('input[type=file]', 'tests/fixtures/no-text.pdf'); await guest.page.click('button:has-text("Загрузить")');
      await guest.page.waitForSelector('.source.stale:has-text("нет текстового слоя")'); const [download] = await Promise.all([guest.page.waitForEvent('download'), guest.page.click('button:has-text("Скачать")')]); assert.equal(download.suggestedFilename(), 'no-text.pdf');

      const { client_id } = await (await fetch(`${w.origin}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 'Ассистент', redirect_uris: ['http://127.0.0.1:43119/cb'] }) })).json();
      await guest.page.route('http://127.0.0.1:43119/**', r => r.fulfill({ body: 'ok' }));
      await guest.page.goto(`/oauth/authorize?${new URLSearchParams({ client_id, redirect_uri: 'http://127.0.0.1:43119/cb', response_type: 'code', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', state: 'st' })}`);
      await guest.page.waitForSelector('h1:has-text("Подключить «Ассистент»?")'); assert.match(await guest.page.textContent('.gate') ?? '', /Гость [A-F0-9]{4}.*127\.0\.0\.1:43119/s); await guest.page.click('button:text-is("Подключить")'); await guest.page.waitForURL(/127\.0\.0\.1:43119\/cb\?.*code=/);
      assert.deepEqual([...anna.errors, ...guest.errors], []);
    } finally { await w.stop(); }
  });
});

test('Создание без названия, приглашение, оформление и PWA', async () => {
  const w = await world();
  try {
    const {page, errors} = await phone(w, 'anna', 393, 852);
    await page.click('.new');
    await page.waitForTimeout(460);
    await page.click('.picker');
    await page.waitForTimeout(400);
    await page.click('[aria-label="Зелёный"]');
    await page.click('[aria-label="calendar"]');
    await page.click('.composer .action');
    await page.waitForSelector('.compact .action:enabled:text-is("Скопировать ссылку")');
    assert.match(await page.inputValue('[aria-label="Ссылка-приглашение"]'), /#invite=/);
    await page.evaluate(() => Object.defineProperty(navigator,'clipboard',{value:{writeText:async (v:string) => sessionStorage.setItem('test-copy',v)}}));
    await page.click('.compact .action:text-is("Скопировать ссылку")');
    await page.waitForSelector('.copied');
    assert.match(await page.evaluate(()=>sessionStorage.getItem('test-copy')||''), /#invite=/);
    await page.waitForSelector('.roster button');
    assert.equal(await page.textContent('.room h1'),'Новый проект');
    await page.click('[aria-label="Меню проекта"]');await page.waitForTimeout(450);
    await page.click('[aria-label="Изменить проект"]');
    await page.waitForTimeout(450);
    await page.fill('.composer input','Общий проект');
    await page.click('.composer .action');
    await page.waitForSelector('.room h1:text-is("Общий проект")');
    await page.click('[aria-label="К проектам"]');
    await page.waitForSelector('.tile:has-text("Общий проект") .calendar');
    const manifest = await (await fetch(w.origin+'/app.webmanifest')).json();
    assert.equal(manifest.display,'standalone');
    for(const item of manifest.icons)assert.equal((await fetch(w.origin+item.src)).headers.get('content-type'),'image/png');
    await page.waitForFunction(()=>navigator.serviceWorker.getRegistration().then(r=>!!r?.active));
    assert.deepEqual(errors,[]);
  } finally {await w.stop()}
});

test('agent page reads, updates and resumes assigned tasks', async () => {
  const w = await world();
  try {
    const {page,context,errors} = await phone(w,'anna');
    const url = '/agent.html?project=' + w.demo.projectId;
    await page.goto(url);
    await page.locator('article').first().waitFor();
    const native = await page.evaluate(async () => {
      const ctx = (document as any).modelContext;
      if (!ctx?.getTools || !ctx.executeTool) return null;
      const tools = await ctx.getTools();
      const call = async (name:string, args:object) => {
        const raw = await ctx.executeTool(tools.find((t:any)=>t.name===name),args);
        return JSON.parse(JSON.parse(raw).content[0].text);
      };
      const {tasks} = await call('my_tasks',{});
      const {id,version} = tasks.find((t:any)=>t.title.includes('Проверить условия'));
      const result = await call('set_task_status',{id,version,status:'blocked'});
      return result.tasks.find((t:any)=>t.id===id).status;
    });
    if (native !== null) assert.equal(native,'blocked');
    console.log('WebMCP',native ?? 'HTML only');
    const card = page.locator('article').filter({hasText:'Проверить условия'});
    assert.equal(await page.locator('article').count(),2);
    await card.locator('select').selectOption('done');
    await card.locator('button').click();
    await page.getByText('Статус сохранён').waitFor();
    await page.close();
    const t = await task(w,'Проверить условия');
    assert.equal(t.fields.status,'done');
    await change(w,'boris',{op:'patch',objectId:t.id,baseVersion:t.version,patch:{fields:{dueDate:'2027-03-01'}}});
    const next = await context.newPage();
    await next.goto(url);
    await next.getByText('Готово · 2027-03-01 · Обновлено').waitFor({timeout:4000});
    assert.deepEqual(errors,[]);
    await context.close();
  } finally {await w.stop();}
});

test('MOST: guest pairs a separate browser, edits tasks, adds decisions and disconnects', async () => {
  const w = await world();
  try {
    const anna = await phone(w, 'anna'),
      guest = await phone(w, null, 390, 844),
      remote = await phone(w, null, 390, 844);
    await openProject(anna.page);
    await anna.page.click('[aria-label="Пригласить участника"]');
    await anna.page.waitForSelector('.compact button.action:enabled');
    await guest.page.goto(await anna.page.inputValue('[aria-label="Ссылка-приглашение"]'));
    await guest.page.waitForSelector('.manualMcp');
    const page = guest.page;
    let agent = remote.page;
    // Simulate only the browser registry. Tool execution uses real HTTP and database.
    await remote.context.addInitScript(()=>{
      const tools = new Map();
      Object.defineProperty(document,'modelContext',{value:{registerTool:(tool:any)=>tools.set(tool.name,tool)}});
      (window as any).executeMost = async (name:string,args:object)=>{
        const result = await tools.get(name).execute(args);
        return JSON.parse(result.content[0].text);
      };
    });
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (s: string) => {
            (window as any).copied = s;
          },
          readText: async () => (window as any).copied,
        },
      });
    });
    await page.click('.welcome .action');
    await page.waitForSelector('.mostCode');
    assert.equal(await page.locator('.welcome input[type=checkbox]').count(), 0);
    const prompt = await page.evaluate(() => navigator.clipboard.readText());
    const link = new URL(prompt.match(/https?:\/\/\S+/)![0]);
    assert.equal(link.origin, w.origin);
    assert.match(link.pathname, /^\/most\/[a-f0-9-]{36}$/);
    assert.match(link.searchParams.get('connect') ?? '', /^[\w-]{43}$/);
    // The interactive browser uses the same project path without the agent-only rendering mode.
    const url = link.origin + link.pathname;
    await agent.goto(url);
    await agent.getByText('Получить код').click();
    await agent.waitForSelector('p:has-text("действует 5 минут")');
    const code = (await agent.locator('.pairing .codeRow').getAttribute('aria-label'))!;
    assert.match(code, /^\d{8}$/);
    await page.fill('.mostCode', '00000000');
    await page.click('.welcome .action');
    await page.waitForSelector('.welcome small:has-text("Код не подходит")');
    await page.locator('.mostCode').evaluate((input, value) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', value.slice(0,4) + ' ' + value.slice(4));
      input.dispatchEvent(new ClipboardEvent('paste', {clipboardData, bubbles:true, cancelable:true}));
    }, code);
    assert.equal(await page.inputValue('.mostCode'),code);
    assert.equal(await page.getByLabel('Права ассистента').count(),0);
    assert.equal(await page.locator('.welcome .codeRow > div').count(),1);
    assert.equal(await page.locator('.welcome .codeRow span').count(),8);
    await page.click('.welcome .action');
    await page.waitForSelector('.welcome h1:has-text("Ждём ассистента")');
    await agent.click('.pairing .action');
    await agent.waitForSelector('nav');
    await page.waitForSelector('.welcome h1:has-text("Ассистент подключён")');
    await page.click('.welcome .action');
    await page.waitForSelector('.roster');
    await page.goto(url);
    await page.waitForSelector('nav');
    await agent.close();
    agent = await remote.context.newPage();
    await agent.goto(url);
    await agent.waitForSelector('nav');
    const fresh = await phone(w, null, 360, 740);
    await fresh.page.goto(url);
    await fresh.page.getByText('Получить код').waitFor();
    assert.equal(await fresh.page.locator('article').count(), 0);
    await fresh.context.close();
    assert.equal(await agent.locator('#access').isVisible(), false);
    const ax = await agent.evaluate(async()=> (window as any).executeMost('project_actions',{}));
    assert.equal(ax.actions.call, undefined);
    assert.deepEqual(ax.permissions, ['read','write_tasks_and_notes']);
    await agent.click('#create summary');
    await agent.fill('[name=title]', 'Подготовить демо');
    await agent.fill('[name=due]', '2027-01-21');
    await agent.click('#new button');
    await page.waitForSelector('article:has-text("Подготовить демо")');
    await page.locator('article input').fill('2027-01-23');
    await page.locator('article button').click();
    await agent.waitForSelector('article:has-text("2027-01-23")');
    await agent.click('#create summary');
    await agent.selectOption('[name=type]', 'note');
    await agent.fill('[name=title]', 'Показываем прототип с телефона');
    await agent.fill('[name=body]', 'Сначала покажем перенос срока.');
    await agent.click('#new button');
    await agent.waitForSelector('article:has-text("Показываем прототип")');
    await agent.fill('#search input', 'прототип');
    await agent.click('#search button');
    await agent.waitForSelector('h1:text-is("Поиск")');
    await agent.waitForSelector('article:has-text("Показываем прототип")');
    await agent.click('[data-mode=history]');
    await agent.waitForSelector('article:has-text("Подготовить демо")');
    assert.equal(await agent.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.click('#access summary');
    assert.equal(await page.locator('#access input[type=checkbox]').count(), 0);
    page.once('dialog', (d) => d.accept());
    await page.click('#revoke');
    await agent.waitForSelector('button:text-is("Получить код")');
    assert.equal(await agent.locator('article').count(), 0);
    await page.goto(url + '?automation=1#access');
    const automation = page.locator('#access input[type=checkbox]');
    await automation.waitFor();
    assert.equal(await automation.isChecked(), false);
    await page.goto(url + '#access');
    await page.locator('#approve input').waitFor();
    assert.equal(await automation.count(), 0);
    await Promise.all([anna.context.close(), guest.context.close(), remote.context.close()]);
  } finally {
    await w.stop();
  }
});

test('Desktop invitation, MCP picker and direct pairing', async () => {
  const w = await world();
  try {
    const anna = await phone(w, 'anna');
    await openProject(anna.page);
    await anna.page.click('[aria-label="Пригласить участника"]');
    await anna.page.waitForSelector('.compact button.action:enabled');
    const invite = await anna.page.inputValue('[aria-label="Ссылка-приглашение"]');
    const size = {width:1366,height:900};
    const context = await browser.newContext({viewport:size,locale:'ru-RU',
      ...(process.env.RECORD_ONBOARDING ? {recordVideo:{dir:'onboarding-video',size}} : {})});
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async(s:string)=>{(window as any).promptText=s;}}}));
    const pause = async (ms:number)=>{ if(process.env.RECORD_ONBOARDING) await page.waitForTimeout(ms); };
    let resume!: () => void;
    const pending = new Promise<void>(resolve => { resume = resolve; });
    await page.route('**/invites/preview', async route => {
      await pending;
      await route.continue();
    });
    try {
      await page.goto(invite);
      await page.getByRole('status', {name:'Загрузка проекта'}).waitFor({state:'attached'});
      assert.equal(await page.locator('.gate, .skeleton').count(),0);
      await page.getByText('Открываем проект…').waitFor();
      assert.equal(await page.locator('.gate, .skeleton').count(),0);
    } finally { resume(); }
    await page.waitForSelector('.manualMcp');
    const rect = await page.locator('.welcome').boundingBox();
    assert.ok(rect && rect.width<=480 && Math.abs(rect.x+rect.width/2-size.width/2)<2 && Math.abs(rect.y+rect.height/2-size.height/2)<2);
    await pause(1800);
    await page.click('.manualMcp');
    await pause(1200);
    await page.click('.choice:text-is("Claude")');
    await page.waitForSelector('.welcomeAddress');
    await pause(1600);
    await page.click('.welcome header button');
    await pause(650);
    await page.click('.welcome header button');
    await pause(1100);
    await page.click('.welcome .action');
    await page.waitForSelector('.mostCode');
    assert.equal(await page.locator('.welcome input[type=checkbox]').count(), 0);
    const prompt:string = await page.evaluate(()=>(window as any).promptText);
    const link = new URL(prompt.match(/https?:\/\/\S+/)![0]);
    const links = prompt.match(/https?:\/\/\S+/g)!;
    assert.equal(links.length,2);
    const project = new URL(links[1]);
    assert.equal(project.origin, w.origin);
    assert.ok(link.searchParams.get('connect'));
    assert.equal(project.searchParams.get('project'),link.searchParams.get('connect'));
    const agent = await browser.newPage({javaScriptEnabled:false});
    await agent.goto(link.href);
    const code = (await agent.locator('h1').innerText()).match(/\d{8}/)?.[0];
    assert.ok(code && /^\d{8}$/.test(code));
    await pause(800);
    await page.locator('.mostCode').pressSequentially(code,{delay:process.env.RECORD_ONBOARDING?175:10});
    await pause(750);
    await page.click('.welcome .action');
    await page.waitForSelector('.welcome h1:has-text("Ждём ассистента")');
    await pause(1100);
    await agent.goto(project.href);
    await agent.getByText('МОСТ — чтение проекта').waitFor();
    await page.waitForSelector('.welcome h1:has-text("Ассистент подключён")');
    await pause(1900);
    await context.close();
    await agent.close();
    await anna.context.close();
  } finally {await w.stop();}
});

test('Заметка внутри задачи на телефоне', async t => {
  const w = await world();
  t.after(w.stop);
  const {page,context,errors} = await phone(w,'anna');
  t.after(()=>context.close());
  await openProject(page);
  await view(page,'Задачи');
  await page.click('.toolbar button');
  await page.fill('.taskComposer [name=title]','Подготовить выступление');
  await page.click('.taskComposer button:text-is("Прикрепить материал")');
  await page.fill('[aria-label="Найти контекст задачи"]','Мария Орлова');
  await page.click('.sheet button:text-is("Найти")');
  await page.click('.sheet button:has-text("Мария Орлова")');
  await page.waitForSelector('.taskMaterials strong:has-text("Мария Орлова")');
  await page.click('.taskAttachment summary');
  await page.fill('[aria-label="Название заметки"]','Требования жюри');
  await page.fill('[aria-label="Текст заметки"]','На выступление **три минуты**.');
  await page.click('.taskComposer button:has-text("Создать задачу")');
  await page.click('.taskNote summary:has-text("Требования жюри")');
  await page.waitForSelector('.taskNoteText:has-text("три минуты")');
  await page.waitForSelector('.card a:has-text("Мария Орлова")');
  await page.click('.card button:text-is("Добавить заметку")');
  await page.fill('[aria-label="Название заметки"]','Формат');
  await page.fill('[aria-label="Текст заметки"]','Только PDF');
  await page.click('.sheet button:text-is("Добавить заметку")');
  await page.waitForSelector('.taskNote summary:has-text("Формат")');
  assert.equal(await page.locator('.taskNote').count(),2);
  assert.doesNotMatch(await page.innerText('.card'),/undefined|contextTail|planConfidence/);
  await page.fill('.taskDate input','2027-03-04');
  await page.waitForSelector('.taskDate:not(:has(span)) input');
  await sound(page,'карточка с материалами');
  assert.deepEqual(errors,[]);
});

test('Задача с заметкой на десктопе', async t => {
  const w = await world();
  t.after(w.stop);
  const {page,context,errors} = await phone(w,'anna',1280,850);
  t.after(()=>context.close());
  await page.click('.hub .projectList button:has-text("ОСП МФТИ")');
  await page.waitForSelector('.room .segments');
  await page.keyboard.press('c');
  await page.fill('.sheet [name=title]','Проверить сценарий');
  await page.fill('.sheet [name=description]','Тест перед защитой');
  await page.click('.taskAttachment summary');
  await page.fill('[aria-label="Текст заметки"]','Проверить демонстрацию');
  await page.click('.sheet button:text-is("Создать задачу")');
  await page.waitForSelector('.taskAttachment',{state:'detached'});
  const entry=await task(w,'Проверить сценарий');
  await page.goto(`/#/p/${w.demo.projectId}/o/${entry.id}`);
  await page.click('.taskNote summary');
  await page.waitForSelector('.taskNoteText:has-text("Проверить демонстрацию")');
  assert.deepEqual(errors,[]);
});
