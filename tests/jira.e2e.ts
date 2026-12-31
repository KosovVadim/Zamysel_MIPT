import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { serve } from '@hono/node-server';
import { chromium, webkit, type Browser } from 'playwright';
import { createApp, type App } from '../src/app.ts';
import { setup } from './helpers.ts';

test('Владелец управляет Fleet и сохраняет проверку в карточку стартапа без передачи кода', async t => {
  const h = await setup();
  const startup = await h.create(h.anna, 'startup', 'Полезная идея');
  const other = await h.access.createProject(h.anna, {name:'Без панели', requestId:'other'});
  const server = async (fetch: (req:Request) => Promise<Response>) => {
    const s = serve({ fetch, port:0, hostname:'127.0.0.1' });
    t.after(async () => {
      if ('closeAllConnections' in s) s.closeAllConnections();
      await new Promise<void>(resolve => s.close(() => resolve()));
    });
    if (!s.listening) await new Promise(done => s.once('listening', done));
    const a = s.address();
    assert.ok(a && typeof a !== 'string');
    return 'http://127.0.0.1:' + a.port;
  };
  const n = { id:'1111111111111111', name:'Тестовая нода', tools:['node'], paired:true, online:true, paused:false, agent:'fixture' };
  const scenario = {id:'case-regression', title:'Регрессионная проверка', tools:['node'], baseSha:'f'.repeat(40)};
  const job = {
    id:'2222222222222222', nodeId:n.id, ticket:{key:'QA-102', title:'Правило <script> в проверке'},
    scenarioId:scenario.id, sourceRepository:'eslint/eslint', status:'verified', tools:['node'], demo:true,
    draft:true, createdAt:new Date().toISOString(), result:{files:['lib/example.js'], baseSha:scenario.baseSha,
      patchDigest:'c'.repeat(64), checks:[{phase:'after', name:'Пример', status:'verified'}]},
  };
  const queue = { ...job, id:'3333333333333333', ticket:{ key:'QA-111', title:'Запуск из очереди' },
    status:'unassigned', nodeId:null as string|null, draft:false, result:null };
  const jobs = [job], submitted: unknown[] = [];
  const patch = '+console.log("local-only")\n';
  const panel = await server(async req => {
    const path = new URL(req.url).pathname;
    if (path === '/') return new Response('Панель');
    if (path === '/api/login') {
      const body = await req.json();
      return body.oneTime ? Response.json({code:'z'.repeat(43)}) :
        Response.json({}, {headers:{'set-cookie':'jai_session=' + 'a'.repeat(43) + '; HttpOnly'}});
    }
    if (path === '/api/dashboard') return Response.json({
      nodes:[n], jobs:submitted.length ? [queue,...jobs] : jobs, scenarios:[scenario], sourceRepository:job.sourceRepository,
      jiraConfigured:true, jevConfigured:true, openJobs:submitted.length, toolNames:{node:'Node.js'}, agentNames:{fixture:'Тесты'},
    });
    if (path === '/api/nodes/' + n.id + '/pause') return Response.json({paused:n.paused = !n.paused});
    if (path === '/api/jobs') { submitted.push(await req.json()); return Response.json({id:queue.id}); }
    if (path === '/api/jobs/' + queue.id + '/route') {
      queue.nodeId = (await req.json()).nodeId;
      queue.status = 'queued';
      return Response.json({id:queue.id});
    }
    if (path === '/api/jobs/' + queue.id + '/cancel') {
      queue.status = 'cancelled';
      return Response.json({id:queue.id});
    }
    if (path === '/api/jobs/' + job.id + '/patch') return new Response(patch);
    return new Response(null, {status:404});
  });
  let app:App, browser:Browser|undefined;
  const origin = await server(async req => app.fetch(req));
  t.after(async () => { await browser?.close(); await app?.files.stop(); await h.close(); });
  const env = {ZAMYSEL_JAI_PROJECT_ID:h.projectId, ZAMYSEL_JAI_URL:panel, ZAMYSEL_JAI_ADMIN_TOKEN:'private-test-only'.repeat(3)};
  const previous = {...process.env};
  try {
    Object.assign(process.env, env);
    app = await createApp({db:h.db, publicUrl:origin, secret:'test-key', filesDir:h.files.dir, embedder:null});
  } finally {
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
  browser = await (process.env.UI_BROWSER === 'webkit' ? webkit : chromium).launch();
  const page = await browser.newPage({viewport:{width:360,height:740}, locale:'ru-RU', colorScheme:'dark'});
  page.setDefaultTimeout(7500);
  const errors:string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const open = async (projectId:string, userId:string) => {
    await page.context().addCookies([{url:origin, name:'zamysel_session', value:await app.access.openSession(userId)}]);
    await page.goto('about:blank');
    await page.goto(origin + '/#/p/' + projectId + '/nodes');
    await page.locator('.fleet').waitFor();
  };
  const current = page.locator('#app > :not([inert]) > .sheet');
  const button = (name:string) => (name === 'Jira AI Engineer' ? page : current).getByRole('button', {name, exact:true});
  const press = async (name:string) => button(name).press('Enter');
  const text = (value:string) => current.getByText(value, {exact:true}).waitFor();
  const fits = async () => assert.ok(await current.evaluate(el => {
    const body = el.querySelector('.body')!;
    return body.scrollWidth <= body.clientWidth + 1;
  }));
  await open(h.projectId, h.boris.userId);
  assert.equal(await button('Jira AI Engineer').count(), 0);
  await open(other.id, h.anna.userId);
  await press('Jira AI Engineer');
  await text('Панель не подключена');
  await fits();
  await open(h.projectId, h.anna.userId);
  await press('Jira AI Engineer');
  await text(n.name);
  await fits();
  const [popup] = await Promise.all([page.waitForEvent('popup'), press('Полное управление')]);
  await popup.waitForURL(panel + '/#login/' + 'z'.repeat(43));
  await popup.close();
  assert.ok(!(await page.content()).includes('z'.repeat(43)));
  await current.getByRole('button', {name:/^Тестовая нода/}).press('Enter');
  await press('Поставить на паузу');
  await current.getByRole('button', {name:/^Тестовая нода.*На паузе/}).press('Enter');
  await press('Возобновить работу');
  await current.getByRole('button', {name:/^Тестовая нода.*Готова/}).waitFor();
  await press('Новый запуск');
  await page.getByLabel('Режим запуска').selectOption('jira');
  await page.getByLabel('Ключ задачи Jira').fill('bad-key');
  await press('Поставить в очередь');
  await text('Укажите ключ задачи в формате PROJ-123.');
  assert.equal(submitted.length, 0);
  await page.getByLabel('Режим запуска').selectOption('live');
  assert.ok(await button('Поставить в очередь').isDisabled());
  await page.getByLabel('Режим запуска').selectOption('fixture');
  assert.equal(await current.getByRole('alert').count(), 0);
  await fits();
  await press('Поставить в очередь');
  await press('Назначить ноду');
  await current.getByRole('combobox', {name:'Нода', exact:true}).selectOption(n.id);
  await press('Назначить');
  await text('В очереди');
  assert.equal(queue.nodeId, n.id);
  assert.deepEqual(submitted, [{scenarioId:scenario.id, expectedSourceRepository:'eslint/eslint'}]);
  await press('Отменить запуск');
  await press('Снять с очереди');
  await text('Отменено');
  await press('Закрыть');
  await current.getByRole('button', {name:/QA-102/}).press('Enter');
  await text('Проверки · 1 из 1');
  await fits();
  await press('Патч');
  assert.equal(await page.getByRole('textbox', {name:'Патч'}).inputValue(), patch);
  const [download] = await Promise.all([page.waitForEvent('download'), press('Скачать .patch')]);
  assert.equal(await readFile(await download.path(), 'utf8'), patch);
  await press('Закрыть');
  await page.setViewportSize({width:1180,height:840});
  await press('В проект');
  await page.getByLabel('Связать с карточкой').selectOption(startup.objectId);
  await fits();
  await press('Сохранить в проект');
  await page.locator('.card h1').filter({hasText:'QA-102'}).waitFor();
  const card = await page.locator('.card').innerText();
  assert.match(card, /Полезная идея/);
  assert.match(card, /lib\/example.js/);
  assert.ok(!card.includes('local-only'));
  assert.deepEqual(errors, []);
});
