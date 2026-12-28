import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup } from './helpers.ts';
import { createApp } from '../src/app.ts';

test('MOST fanout: 24 simultaneous HTTP streams, 10 published events', { timeout: 90000 }, async () => {
  const w = await setup();
  const dir = await mkdtemp(join(tmpdir(),'most-load-'));
  const app = await createApp({db:w.db, publicUrl:'http://localhost', secret:'test', filesDir:dir,embedder:null});
  const server:any = serve({fetch:app.fetch, port:0, hostname:'127.0.0.1'});
  const readers:ReadableStreamDefaultReader<string>[] = [];
  try {
    if (!server.listening) await new Promise(done=>server.once('listening',done));
    const url = 'http://127.0.0.1:'+server.address().port+'/most/'+w.projectId;
    const people = [w.anna,w.boris,w.stranger,await w.person('fourth')];
    for (const person of people.slice(2)) await w.access.acceptInvite(person,await w.token());
    const cookies = await Promise.all(people.map(async person=>'zamysel_session='+await w.access.openSession(person.userId)));
    const connect = (cookie:string)=>fetch(url,{headers:{cookie,Accept:'text/event-stream'},signal:AbortSignal.timeout(60000)});
    await Promise.all(Array.from({length:24},async (_,i)=>{
      const res = await connect(cookies[i%4]);
      assert.equal(res.status,200);
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      readers.push(reader);
      assert.match((await reader.read()).value!,/event: ready/);
    }));
    assert.equal((await connect(cookies[0])).status,429);
    const durations:number[]=[];
    for(let i=0;i<10;i++){
      const start=performance.now();
      const {eventId}=await w.create(w.anna,'task','Проверка '+i);
      assert.ok(eventId);
      await Promise.all(readers.map(async reader=>{
        let data='';
        while (!data.includes(eventId)) {
          const part=await reader.read();
          assert.ok(!part.done);
          data+=part.value;
        }
        durations.push(performance.now()-start);
      }));
    }
    durations.sort((a,b)=>a-b);
    console.log({deliveries:durations.length,p95Ms:Math.ceil(durations[227]),maxMs:Math.ceil(durations.at(-1)!)});
  } finally {
    await Promise.allSettled(readers.map(r=>r.cancel()));
    server.closeAllConnections();
    await new Promise(done=>server.close(done));
    await app.files.stop();
    await w.close();
    await rm(dir,{recursive:true,force:true});
  }
});
