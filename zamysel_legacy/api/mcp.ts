import { createRuntime } from '../src/runtime.js';
import { createDeploymentHandler } from '../src/deployment.js';
// Stateless protocol; only the connection pool is reused on warm instances.
let runtime: ReturnType<typeof createRuntime> | undefined;
const handle = createDeploymentHandler(async () => {
  runtime ??= createRuntime().catch(error => { runtime = undefined; throw error; });
  return runtime;
});
export const POST = handle;
export const GET = POST;
export const DELETE = POST;
export const HEAD = POST;
export const OPTIONS = POST;
