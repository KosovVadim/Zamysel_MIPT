import { serve } from '@hono/node-server';
import { createRuntime } from './runtime.js';

const runtime = await createRuntime();
const port = Number(process.env.PORT ?? 3000);
const server = serve({fetch:runtime.fetch,port,hostname:'127.0.0.1'}, () => {
  console.log(`Замысел MCP: http://127.0.0.1:${port}/mcp`);
});
for (const signal of ['SIGTERM','SIGINT']) process.on(signal,() => {
  server.close(async () => { await runtime.db.close(); process.exit(0); });
});
