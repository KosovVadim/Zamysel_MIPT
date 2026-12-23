import { serve } from '@hono/node-server';
import { migrate } from './db.ts';
import { createRuntime, readConfig } from './runtime.ts';

const config = readConfig();
const { app, db, close } = await createRuntime(config, e => console.log(JSON.stringify({ time: new Date().toISOString(), ...e })));
// Локально миграции применяются сами. В production это отдельный явный шаг: npm run migrate.
if (config.mode !== 'production') await migrate(db);
app.files.start();
const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, () => console.log(`Физтех.Замысел: ${config.publicUrl}   MCP: ${config.publicUrl}/mcp`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { server.close(async () => { await close(); process.exit(0); }); (server as any).closeAllConnections?.(); });
