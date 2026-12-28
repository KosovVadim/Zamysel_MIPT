import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { serve } from '@hono/node-server';
import { chromium, webkit, type Browser } from 'playwright';
import { createApp, type App } from '../src/app.ts';
import { heartbeat } from '../src/nodes.ts';
import { setup } from './helpers.ts';

test('Подключение исполнителя на телефоне и ноутбуке, проверка настроек и живой индикации', async t => {
  const h = await setup();
  const title = 'Местная модель';
  const id = (await h.create(h.anna, 'node', title, { agent:'Исполнитель', tools:['Проверки'], purpose:'Контекст проекта' })).objectId;
  let app: App, browser: Browser | undefined;
  const server = serve({ fetch:(r: Request) => app.fetch(r), port:0, hostname:'127.0.0.1' });
  t.after(async () => {
    await browser?.close();
    if ('closeAllConnections' in server) server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await app?.files.stop();
    await h.close();
  });
  if (!server.listening) await new Promise(done => server.once('listening',done));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  app = await createApp({ db:h.db, publicUrl:origin, secret:'test-key', filesDir:h.files.dir, embedder:null });
  browser = await (process.env.UI_BROWSER === 'webkit' ? webkit : chromium).launch();
  const page = await browser.newPage({ viewport:{ width:1024, height:800 }, colorScheme:'dark', locale:'ru-RU' });
  page.setDefaultTimeout(7500);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.context().addCookies([{ url:origin, name:'zamysel_session', value:await app.access.openSession(h.anna.userId) }]);
  await page.addInitScript(project => localStorage.setItem('view:' + project, 'nodes'), h.projectId);
  await page.goto(origin + '/#/p/' + h.projectId);
  await page.locator('.segments [aria-label="Люди"][aria-current]').waitFor();
  assert.equal(await page.locator('.fleet').count(), 0);
  await page.goto(origin + '/#/p/' + h.projectId + '/o/' + id);
  const connect = page.locator('.card button:text-is("Подключить исполнителя")');
  await connect.waitFor();
  const overflow = async (target: string) => page.locator(target).evaluate(el => el.scrollWidth - el.clientWidth);
  assert.ok(await overflow('.card') <= 1);
  await page.setViewportSize({ width:360, height:740 });
  await connect.press('Enter');
  const dialog = page.getByRole('dialog',{ name:'Подключить исполнителя' });
  await dialog.getByText('Нет сигнала').waitFor();
  const next = dialog.getByText('Подготовить настройки');
  await next.press('Enter');
  assert.match(await dialog.getByRole('alert').innerText(), /имя модели/);
  await dialog.getByLabel('Имя модели').fill('qwen2.5:3b');
  await dialog.getByLabel('Адрес модели').fill('https://outside.test/v1/chat/completions');
  await next.press('Enter');
  assert.match(await dialog.getByRole('alert').innerText(), /локальный адрес/);
  await dialog.getByLabel('Адрес модели').fill('http://127.0.0.1:8080/v1/chat/completions');
  await dialog.getByLabel('Формат ответа').selectOption('plan');
  await dialog.getByLabel('Символов контекста').fill('10000');
  await next.press('Enter');
  const config = await dialog.getByLabel('Настройки исполнителя').inputValue();
  assert.equal(config, [
    'PUBLIC_URL=' + origin, 'WORKER_PROJECT=' + h.projectId, 'WORKER_NODE=' + id,
    'WORKER_MODEL_URL=http://127.0.0.1:8080/v1/chat/completions', 'WORKER_MODEL=qwen2.5:3b', 'WORKER_FORMAT=plan',
    'WORKER_CONTEXT_CHARS=10000', 'WORKER_LOGIN=', 'WORKER_PASSWORD=',
  ].join('\n'));
  assert.ok(await overflow('.sheet .body') <= 1);
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByText('Скачать .env.worker').press('Enter')]);
  assert.equal((await readFile(await download.path(), 'utf8')).trim(),config);
  await dialog.getByText('К проверке').press('Enter');
  assert.match(await dialog.getByLabel('Команду проверки', {exact:true}).inputValue(), /--check/);
  assert.match(await dialog.getByLabel('Команду запуска', {exact:true}).inputValue(), /--watch/);
  const refresh = () => dialog.getByRole('button', {name:'Обновить статус'}).press('Enter');
  for (const [state, label] of [['busy','В работе'], ['error','Ошибка'], ['idle','На связи'], ['stopped','Остановлен']] as const) {
    await heartbeat(h.db,h.boris,h.projectId,id,{ kind:'worker',state });
    await refresh();
    await dialog.getByText(label, {exact:true}).waitFor();
  }
  assert.ok(await overflow('.sheet .body') <= 1);
  await dialog.getByText('Закрыть мастер').press('Enter');
  await dialog.waitFor({state:'hidden'});
  await connect.waitFor();
  await page.locator('.card button:text-is("Контекст ноды")').press('Enter');
  await page.getByLabel('Набор материалов').selectOption('8k');
  await page.getByText('Посмотреть JSON').press('Enter');
  const packet = JSON.parse(await page.getByLabel('Пакет контекста').inputValue());
  assert.equal(packet.coverage.budget, 8000);
  assert.equal(packet.node.id, id);
  assert.ok(await overflow('.sheet .body') <= 1);
  assert.deepEqual(errors,[]);
});
