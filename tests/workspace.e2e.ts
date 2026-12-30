import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { serve } from '@hono/node-server';
import { chromium, webkit } from 'playwright';
import { createApp, type App } from '../src/app.ts';
import { sha } from '../src/access.ts';
import { chat } from '../src/infobot.ts';
import { heartbeat } from '../src/nodes.ts';
import { setup } from './helpers.ts';

test('Инфобот, темы, цитаты, уточнение, общий контекст и список задач', async t => {
  const h = await setup();
  t.after(h.close);
  const guest = randomUUID();
  const nodeId = (await h.create(h.anna,'node','Nano',{memory:'Не выдавать гостям'})).objectId;
  const noteId = (await h.create(h.anna,'note','Регламент',{body:'Проверяет Анна.'})).objectId;
  const temporary = await h.create(h.anna,'note','Черновик',{body:'Временный материал.'});
  const config = { INFOBOT_PROJECT_ID:h.projectId, INFOBOT_NODE_ID:nodeId, INFOBOT_GUEST_HASH:sha(guest) };
  for (const [k,v] of Object.entries(config)) {
    const old = process.env[k];
    process.env[k] = v;
    t.after(() => { if(old===undefined)delete process.env[k]; else process.env[k]=old; });
  }
  await heartbeat(h.db,h.boris,h.projectId,nodeId,{kind:'nano',state:'idle'});
  const initial = await chat(h.db,h.graph,guest,async()=>h.stranger.userId,
    {requestId:randomUUID(),question:'Кто проверяет?',materialId:noteId},'test');
  const objectId = initial.submitted!;
  const op = {op:'work',objectId,nodeId};
  const started = await h.ok(h.boris,{...op,status:'doing',baseVersion:2});
  const result = JSON.stringify({answer:'Проверяет Анна. [1]',indexed:1,engine:'E5',model:'Тест',
    sources:[{id:noteId,title:'Регламент',version:1,part:1,body:'Проверяет Анна.',cosine:.92}]});
  await h.ok(h.boris,{...op,status:'done',baseVersion:started.version,result});
  let app:App;
  const server = serve({fetch:(r:Request)=>app.fetch(r),port:0,hostname:'127.0.0.1'});
  if(!server.listening)await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>{if('closeAllConnections' in server)server.closeAllConnections();server.close()});
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const origin = 'http://127.0.0.1:'+addr.port;
  app = await createApp({db:h.db,publicUrl:origin,secret:'test',filesDir:h.files.dir,embedder:null});
  t.after(()=>app.files.stop());
  const browser = await (process.env.UI_BROWSER==='webkit'?webkit:chromium).launch();
  try {
    const page = await browser.newPage({ viewport:{width:320,height:740},colorScheme:'dark',locale:'ru-RU' });
    page.setDefaultTimeout(10000);
    const errors:string[] = [];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(origin+'/infobot.html#'+guest);
    await page.getByText('Nano на связи').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
    await page.getByLabel('Тема оформления').selectOption('sage');
    await page.reload();
    await page.locator('#continue').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'),'sage');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.getByLabel('Открыть источник 1').press('Enter');
    assert.ok(await page.locator('#sources details').evaluate((el:any)=>el.open));
    assert.equal(await page.locator('#sources a').count(),0);
    await page.locator('#showGraph').press('Enter');
    await page.locator('#graph .graph-node').first().waitFor();
    await page.locator('#closeGraph').press('Enter');
    await page.locator('#continue').press('Enter');
    assert.equal(await page.locator('#focusNote').inputValue(),noteId);
    await page.getByLabel('Вопрос по проекту').fill('А когда?');
    await page.getByLabel('Вопрос по проекту').press('Enter');
    await page.getByText('А когда?',{exact:true}).waitFor();
    assert.match(await page.locator('#parent').innerText(),/Кто проверяет/);
    const followup = await h.graph.get(h.anna,h.projectId,await page.locator('#history').inputValue());
    assert.ok(followup.links.some(l=>l.toId===objectId&&l.relation==='mentions'));
    assert.ok(followup.links.some(l=>l.toId===noteId&&l.relation==='about'));
    // Polling must not expand a question to the entire project if the chosen source disappears.
    const scope=page.locator('#focusNote'), field=page.getByLabel('Вопрос по проекту');
    await scope.selectOption(temporary.objectId);
    await field.fill('Вопрос по черновику');
    await h.ok(h.anna,{op:'delete',objectId:temporary.objectId,baseVersion:temporary.version});
    for(let i=0;i<2;i++) {
      const refreshed=page.waitForResponse(r=>r.url()===origin+'/infobot');
      await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
      await refreshed;
      await page.getByText('Отправка приостановлена').waitFor();
      assert.equal(await scope.inputValue(),temporary.objectId);
      assert.ok(await page.getByLabel('Отправить').isDisabled());
    }
    await field.press('Enter');
    assert.equal(await field.inputValue(),'Вопрос по черновику');
    await scope.selectOption('');
    assert.ok(await page.getByLabel('Отправить').isEnabled());
    await page.context().addCookies([{url:origin,name:'zamysel_session',value:await app.access.openSession(h.anna.userId)}]);
    await page.setViewportSize({width:1280,height:840});
    await page.goto(origin+'/#/p/'+h.projectId);
    const tasks = page.locator('.segments [aria-label="Задачи"]');
    await tasks.click();
    const entry = page.locator('.records a').filter({hasText:'А когда?'});
    await entry.first().waitFor();
    assert.equal(await page.locator('.project-shortcuts,.board,.board-toggle').count(),0);
    assert.equal(await page.locator('.segments button').count(),3);
    await page.setViewportSize({width:360,height:740});
    await page.waitForFunction(()=>innerWidth===360 && !matchMedia('(min-width: 960px)').matches);
    await entry.first().press('Enter');
    await page.locator('.card h1').waitFor();
    assert.doesNotMatch(await page.locator('.card').innerText(),/\b(false|undefined|null)\b/);
    await page.goBack();
    await page.locator('.card').waitFor({state:'detached'});
    await entry.first().waitFor();
    assert.equal(await page.locator('.board,.board-toggle').count(),0);
    assert.ok(await page.locator('.room > .middle').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    await page.setViewportSize({width:1280,height:840});
    await page.waitForFunction(()=>innerWidth===1280 && matchMedia('(min-width: 960px)').matches);
    await page.locator('.records a').filter({hasText:'Кто проверяет?'}).first().press('Enter');
    await page.getByText('В память проекта',{exact:true}).press('Enter');
    const form = page.locator('.sheet form');
    assert.match(await form.locator('[name=body]').inputValue(),/Регламент · v1/);
    await form.getByText('Создать',{exact:true}).press('Enter');
    await form.waitFor({state:'detached'});
    await page.goBack();
    const material = (await h.graph.list(h.anna,{mode:'list',projectId:h.projectId,filters:{types:['shared_context']}})).items[0];
    assert.ok((await h.graph.get(h.anna,h.projectId,material.id)).links.some(l=>l.toId===objectId&&l.relation==='context'));
    // Прямые ссылки оставляют обычные три вкладки и не меняют сохранённый раздел.
    const projectUrl = origin+'/#/p/'+h.projectId;
    await page.goto(projectUrl+'/memory');
    const record = page.locator('.records a[href$="'+material.id+'"]');
    await record.waitFor();
    await page.locator('.records a[href$="'+nodeId+'"]').waitFor();
    assert.equal(await page.locator('.segments button').count(),3);
    await page.reload();
    await record.press('Enter');
    await page.locator('.card h1').waitFor();
    await page.reload();
    await page.locator('.card h1').waitFor();
    await page.goBack();
    await record.waitFor();
    await page.locator('.records .toolbar button').press('Enter');
    await page.locator('.sheet [name=body]').waitFor();
    await page.goBack();
    await page.goto(projectUrl+'/nodes');
    await page.locator('.fleet .worker-link').filter({hasText:'На связи'}).waitFor();
    await page.locator('.fleet .job-name').filter({hasText:'А когда?'}).waitFor();
    assert.equal(await page.evaluate(id=>localStorage.getItem('view:'+id),h.projectId),'tasks');
    await tasks.press('Enter');
    await entry.first().waitFor();
    assert.equal(page.url(),projectUrl);
    assert.equal(await page.locator('.fleet').count(),0);
    await page.goto(projectUrl+'/graph');
    const graph = page.getByRole('dialog',{name:'Граф знаний'});
    await graph.locator('.graph-node').first().waitFor();
    await page.reload();
    await graph.getByRole('button',{name:'Заметка · Регламент'}).press('Enter');
    await page.locator('.card h1').waitFor();
    await page.reload();
    await page.locator('.card h1').waitFor();
    await page.goBack();
    await graph.locator('.graph-node').first().waitFor();
    await graph.getByRole('button',{name:'Закрыть',exact:true}).press('Enter');
    await graph.waitFor({state:'hidden'});
    assert.equal(page.url(),projectUrl);
    await entry.first().waitFor();
    // Rejected submissions are limited per IP without consuming either shared quota.
    const post = (ip:number,key:string,reindexId:string)=>app.fetch(new Request(origin+'/infobot',{
      method:'POST',headers:{origin,'Content-Type':'application/json','X-Chat-Key':key},
      body:JSON.stringify({requestId:randomUUID(),reindexId})
    }),{incoming:{socket:{remoteAddress:'127.0.0.'+ip}}});
    for(let i=0;i<30;i++) {
      const response = i%2 ? await post(i+2,'invalid',noteId) : await post(i+2,guest,'invalid');
      assert.equal(response.status,i%2?404:422);
    }
    assert.equal((await post(40,guest,noteId)).status,200);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});
