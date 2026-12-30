// The event stream is a wake-up signal. The journal and the consumer's acknowledged
// cursor remain authoritative across reconnects, dropped signals and restarts.
const pause=(ms,signal)=>new Promise(resolve=>{
  function finish(){clearTimeout(timer); signal.removeEventListener('abort',finish); resolve();}
  const timer=setTimeout(finish,ms);
  signal.addEventListener('abort',finish,{once:true});
  if(signal.aborted) finish();
});

async function streamWake(response,notify) {
  if (!response.headers.get('content-type')?.includes('text/event-stream') || !response.body) {
    await response.body?.cancel();
    throw Error('SSE unavailable');
  }
  const reader=response.body.getReader(), decode=new TextDecoder();
  let buffer='';
  try {
    for(;;) {
      const {value,done}=await reader.read();
      if(done) return;
      buffer+=decode.decode(value,{stream:true});
      const frames=buffer.split(/\r?\n\r?\n/);
      buffer=frames.pop();
      for(const frame of frames) {
        const name=/^event: *(\w+)/m.exec(frame)?.[1];
        if(name==='unavailable') throw Error('reconnect');
        if(name==='changes'||name==='reset') await notify();
      }
    }
  } finally { await reader.cancel().catch(()=>{}); }
}

export function watchMost(path,cursor,notify,denied,options={}) {
  const controller=new AbortController(), {signal}=controller;
  const get=options.fetch || globalThis.fetch;
  async function loop() {
    let mode=options.stream===false?'wait':'sse', failures=0;
    while(!signal.aborted) {
      const since=cursor();
      if(!since) return;
      const start=Date.now();
      try {
        const headers={...options.headers,'Most-Cursor':since,Accept:mode==='sse'?'text/event-stream':'application/json'};
        const response=await get(path+'?action='+(mode==='wait'?'wait_for_team_event':'changes'),{
          headers,cache:'no-store',redirect:'error',
          signal:AbortSignal.any([signal,AbortSignal.timeout(mode==='sse'?100000:35000)])
        });
        if([401,403,404,422].includes(response.status)) {
          await response.body?.cancel();
          if(!signal.aborted) denied(response.status);
          return;
        }
        if(!response.ok) {
          await response.body?.cancel();
          throw Error('HTTP '+response.status);
        }
        if(mode==='sse') {
          await streamWake(response,notify);
          if(Date.now()-start<5000) throw Error('short stream');
        } else {
          const data=await response.json();
          if(data.reset||data.events?.length||data.hasMore) await notify();
          // Actor changes without object deltas still need a later checkpoint.
          if(mode==='poll'||cursor()===since && Date.now()-start<1000)
            await pause(mode==='poll'?15000:2000,signal);
        }
        failures=0;
      } catch {
        if(signal.aborted) return;
        mode=mode==='sse'?'wait':'poll';
        await pause(Math.min(30000,1000*2**failures++),signal);
      }
    }
  }
  return {close:()=>controller.abort(),done:loop()};
}
