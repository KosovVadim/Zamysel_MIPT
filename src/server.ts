import { serve } from '@hono/node-server';
import { migrate } from './db.ts';
import { createRuntime, readConfig } from './runtime.ts';

const config = readConfig();
const { app, db, close } = await createRuntime(config, e => console.log(JSON.stringify({ time: new Date().toISOString(), ...e })));
// Локально миграции применяются сами. В production это отдельный явный шаг: npm run migrate.
if (config.mode !== 'production') await migrate(db);
app.files.start();
const stopJobs=app.jobs.start();
let draining = false;
const timer = setInterval(async () => {
  if(draining) return;
  draining=true;
  try { await app.events.drain(); }
  catch { console.error('Deadline event delivery unavailable'); }
  try { await app.runs.drain(); }
  catch { console.error('Project run recovery unavailable'); }
  finally { draining=false; }
}, 3000);
timer.unref();
const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, () => console.log(`Физтех.Замысел: ${config.publicUrl}   MCP: ${config.publicUrl}/mcp`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { clearInterval(timer); const stopped=stopJobs(); server.close(async () => { await stopped; await close(); process.exit(0); }); (server as any).closeAllConnections?.(); });
