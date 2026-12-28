// Stream JSONL from the application log. No project names, IDs or codes needed.
import { createInterface } from 'node:readline';
export async function metrics(lines:AsyncIterable<string> | Iterable<string>) {
  const times:number[] = [];
  let issued=0, approved=0, agentCalls=0, webCalls=0;
  for await (const line of lines) {
    let item;
    try { item=JSON.parse(line); } catch { continue; }
    if (!item || typeof item.op !== 'string') continue;
    if (item.op === 'most.activated' && Number.isFinite(item.ttvMs)) times.push(item.ttvMs);
    if (item.status !== 200 || item.code !== 'ok') continue;
    if (item.op === 'most.pair') issued++;
    if (item.op === 'most.approve') approved++;
    if (item.op === 'most.agent' || /^mcp\.(query|mutate|sync|members|files|projects)$/.test(item.op)) agentCalls++;
    if (['most.web','POST /query','POST /projects/{projectId}/mutations',
      'GET /projects/{projectId}/objects/{id}','GET /projects/{projectId}/manifest',
      'GET /projects/{projectId}/activity','GET /projects/{projectId}/files/{id}'].includes(item.op)) webCalls++;
  }
  times.sort((a,b)=>a-b);
  const percentile = (p:number)=>times[Math.ceil(times.length*p)-1] ?? null;
  return {issued,approved,activated:times.length,activationRatio:issued ? times.length/issued : null,
    ttvMs:{p50:percentile(.5),p95:percentile(.95)},agentCalls,webCalls,noTouch:webCalls ? agentCalls/webCalls : null};
}
if (import.meta.main) console.log(JSON.stringify(await metrics(createInterface({input:process.stdin})),null,2));
