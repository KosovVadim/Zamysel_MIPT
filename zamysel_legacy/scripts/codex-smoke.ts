// Deterministic compatibility test using the installed Codex CLI MCP stack.
// No model turn, agent delegation, API key or ChatGPT subscription is used.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import assert from 'node:assert/strict';
import { credentials } from './client-lib.js';

const {values} = parseArgs({options:{credentials:{type:'string'},project:{type:'string'}}});
async function main() {
  const {token,projectId:fromFile} = await credentials(values.credentials);
  const projectId=values.project ?? fromFile;
  if (!projectId) throw new Error('Нужен --project или projectId в --credentials.');
  const url=process.env.MCP_URL ?? 'http://127.0.0.1:3000/mcp';
  const config=`mcp_servers={zamysel_smoke={url=${JSON.stringify(url)},bearer_token_env_var="ZAMYSEL_CODEX_SMOKE_TOKEN",startup_timeout_sec=20}}`;
  const child=spawn('codex',['app-server','-c',config],{
    env:{...process.env,ZAMYSEL_CODEX_SMOKE_TOKEN:token},stdio:['pipe','pipe','pipe'],
  });
  let nextId=0;
  const pending=new Map<number,{resolve:(v:any)=>void;reject:(e:Error)=>void;timer:NodeJS.Timeout}>();
  const lines=createInterface({input:child.stdout});
  lines.on('line',line=>{
    let message:any;try{message=JSON.parse(line);}catch{return;}
    if(message.id===undefined)return;
    const item=pending.get(message.id);if(!item)return;
    pending.delete(message.id);clearTimeout(item.timer);
    if(message.error)item.reject(new Error(JSON.stringify(message.error)));else item.resolve(message.result);
  });
  // Diagnostics may include host configuration; do not print or persist them.
  child.stderr.resume();
  child.on('error',e=>{for(const item of pending.values()){clearTimeout(item.timer);item.reject(e);}pending.clear();});
  child.on('exit',()=>{for(const item of pending.values()){clearTimeout(item.timer);item.reject(new Error('Codex app-server exited.'));}pending.clear();});
  const request=(method:string,params:Record<string,unknown>)=>new Promise<any>((resolve,reject)=>{
    const id=++nextId,timer=setTimeout(()=>{pending.delete(id);reject(new Error(`Timeout: ${method}`));},30000);
    pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  });
  try {
    await request('initialize',{clientInfo:{name:'zamysel-smoke',version:'1.0.0'},capabilities:{experimentalApi:true}});
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'initialized',params:{}})+'\n');
    const started=await request('thread/start',{cwd:process.cwd(),ephemeral:true,environments:[],approvalPolicy:'never',baseInstructions:'Deterministic MCP compatibility harness. No model turns.'});
    const threadId=started.thread.id;
    const tool=async(name:string,args:Record<string,unknown>)=>{
      const result=await request('mcpServer/tool/call',{threadId,server:'zamysel_smoke',tool:name,arguments:args});
      assert.ok(!result.isError,JSON.stringify(result.content));
      return result.structuredContent ?? JSON.parse(result.content[0].text);
    };
    const sync=await tool('sync',{projectId});
    assert.ok(sync.self.ownPath);
    console.log('PASS: Codex CLI Streamable HTTP + bearer → sync');
    const before=await tool('document',{projectId,action:'read',path:sync.self.ownPath});
    const body='# Проверка Codex CLI\n\n```json tasks\n{"tasks":[{"id":"CLI-1","title":"Проверить запись через Codex CLI","status":"done"}]}\n```\n\n## Результаты\nЗапись выполнена через MCP-стек установленного Codex CLI (app-server), без запуска модели.\n';
    const write=await tool('document',{projectId,action:'write',path:sync.self.ownPath,body,expectedVersion:before.version});
    const after=await tool('document',{projectId,action:'read',path:sync.self.ownPath});
    assert.equal(after.body,body);assert.equal(after.version,write.version);assert.ok(after.version>before.version);
    console.log('PASS: Codex CLI document read → write(expectedVersion) → read-back');
    // Leave no sample task or notes in a real user's personal file.
    await tool('document',{projectId,action:'write',path:sync.self.ownPath,body:before.body,expectedVersion:after.version});
    console.log('PASS: previous personal Markdown restored with a new version');
  } finally {
    child.stdin.end();child.kill('SIGTERM');lines.close();
    for(const item of pending.values())clearTimeout(item.timer);
  }
}
main().catch(e=>{console.error(e instanceof Error?e.message:'Codex smoke failed');process.exitCode=1;});
