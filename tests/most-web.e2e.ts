import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright';
import {serve} from '@hono/node-server';
import {tmpdir} from 'node:os';
import {setup} from './helpers.ts';
import {createApp} from '../src/app.ts';

test('MOST: plain text links, human approval and one atomic batch',async t=>{
  const w=await setup();
  const server=serve({hostname:'127.0.0.1',port:0,fetch:r=>app.fetch(r)});
  if(!server.listening) await new Promise(resolve=>server.once('listening',resolve));
  const address=server.address();
  assert.ok(address && typeof address==='object');
  const origin='http://127.0.0.1:'+address.port;
  const app:Awaited<ReturnType<typeof createApp>>=await createApp({db:w.db,publicUrl:origin,secret:'test',filesDir:tmpdir(),embedder:null});
  t.after(async()=>{server.close();await app.files.stop();await w.close();});
  const browser=await (process.env.UI_BROWSER==='webkit'?webkit:chromium).launch({executablePath:process.env.MOST_BROWSER_PATH});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:360,height:720}});
  await page.context().addCookies([{url:origin,name:'zamysel_session',value:await app.access.openSession(w.boris.userId)}]);
  const path=origin+'/most/'+w.projectId;
  async function device(data:object){
    const res=await page.request.post(path+'/device',{headers:{Origin:origin},data});
    assert.equal(res.status(),200);
    return res.json();
  }
  const {nonce}=await device({action:'issue'});
  const codePage=await (await fetch(path+'?connect='+nonce)).text();
  const code=/Код подключения: (\d{8})/.exec(codePage)![1];
  await device({action:'approve',code});
  const html=await (await fetch(path+'?project='+nonce)).text();
  const prefix=/<code>(https?:[^<]+\?draft=[a-f0-9-]+#)<\/code>/.exec(html)![1];
  assert.ok(!prefix.includes(nonce));
  const batch=[{type:'task',title:'Спросить ГигаЧат & Алису + #1'},{type:'note',title:'Проверка',text:'Привет, мир'}];
  const link=prefix+'batch='+encodeURIComponent(JSON.stringify(batch));
  const count=async()=> (await w.db.query('select id from objects where project_id=$1 and title in ($2,$3)',[w.projectId,batch[0].title,batch[1].title])).length;
  await page.goto(link);
  const save=page.getByRole('button',{name:'Сохранить'});
  await save.waitFor({timeout:8000});
  assert.equal(await count(),0);
  assert.ok((await page.locator('dl').innerText()).includes(batch[0].title));
  await save.click();
  await page.getByText('Сохранено в проекте.',{exact:true}).waitFor();
  assert.equal(await count(),2);
});
