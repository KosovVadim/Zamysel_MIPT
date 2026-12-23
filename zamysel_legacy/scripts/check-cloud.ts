import { readFile } from 'node:fs/promises';

async function main() {
  let saved: {url?:string;productionUrl?:string} = {};
  if (!process.argv[2]) {
    try { saved = JSON.parse(await readFile('.local/deployment.json','utf8')); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      saved = JSON.parse(await readFile('deploy.config.json','utf8'));
    }
  }
  const origin = new URL(process.argv[2] ?? saved.url ?? saved.productionUrl!).origin;
  const request = (path: string) => fetch(`${origin}${path}`,{redirect:'error',signal:AbortSignal.timeout(20000)});
  const health = await request('/health');
  if (health.status !== 200) throw new Error(`Health HTTP ${health.status}`);
  const metadata = await health.json();
  if (metadata.service !== 'zamysel' || metadata.live !== true) throw new Error('Unexpected health response');
  console.log(`PASS: ${origin}/health — service is live`);
  const ready = await request('/ready');
  const readiness = await ready.json();
  if (!metadata.configured) {
    if (ready.status !== 503 || readiness.error !== 'SETUP_REQUIRED') throw new Error('Expected explicit Supabase setup state');
    const mcp = await fetch(`${origin}/mcp`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',redirect:'error',signal:AbortSignal.timeout(20000)});
    if (mcp.status !== 503 || (await mcp.json()).error !== 'SETUP_REQUIRED') throw new Error('MCP must reject calls until configured');
    console.log('PASS: /ready and /mcp refuse data operations until Supabase is configured');
    console.log(`Remaining configuration: ${metadata.missing.join(', ')}`);
  } else {
    if (ready.status !== 200 || readiness.databaseReady !== true) throw new Error('Database/schema readiness check failed');
    const mcp = await request('/mcp');
    if (mcp.status !== 401) throw new Error('Unauthenticated MCP request must return 401');
    console.log('PASS: database schema is ready; MCP requires authentication');
    console.log('Next: authenticated MCP acceptance story with your project credentials.');
  }
}
main().catch(e=>{console.error(e instanceof Error?e.message:'Cloud check failed');process.exitCode=1;});
