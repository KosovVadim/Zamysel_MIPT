import {z} from 'zod';
import {endpoints, Fault, type Endpoint, type EndpointKey} from './contract.ts';

// Only these project operations are reachable. Neither paths nor project IDs
// come from tool arguments. Reuse the application's schemas and handlers.
const routes = {
  graph:'GET /projects/{projectId}/graph',
  query:'POST /query',
  schema:'GET /projects/{projectId}/schema/{type}',
  members:'GET /projects/{projectId}/members',
  nodes:'GET /projects/{projectId}/nodes',
  nodeStatus:'GET /projects/{projectId}/nodes/{id}/status',
  nodeContext:'GET /projects/{projectId}/nodes/{id}/context',
  queue:'GET /projects/{projectId}/queue',
  heartbeat:'POST /projects/{projectId}/nodes/{id}/heartbeat',
  mutate:'POST /projects/{projectId}/mutations',
  fileRead:'GET /projects/{projectId}/files/{id}',
  filePrepare:'POST /projects/{projectId}/files/prepare',
  fileComplete:'POST /projects/{projectId}/files/complete',
  fileRetry:'POST /projects/{projectId}/files/{id}/retry',
  seen:'POST /projects/{projectId}/seen',
  createProject:'POST /projects',
  updateProject:'PUT /projects/{projectId}/appearance',
  extendSchema:'PUT /projects/{projectId}/schema/{type}',
  trustedSources:'PUT /projects/{projectId}/trusted-sources',
  invite:'POST /projects/{projectId}/invites',
  revokeInvite:'DELETE /projects/{projectId}/invites/{id}',
  revokeShared:'POST /projects/{projectId}/revoke-shared',
  removeMember:'DELETE /projects/{projectId}/members/{id}',
} as const satisfies Record<string,EndpointKey>;
const admin = new Set(['updateProject','extendSchema','trustedSources','invite','revokeInvite','revokeShared','removeMember']);
const upload = z.strictObject({name:z.string().trim().min(1).max(200),text:z.string().min(1).max(200000),
  mime:z.enum(['text/plain','text/markdown']).default('text/markdown'),requestId:z.string().min(1).max(100)});
export const toolNames = [...Object.keys(routes),'uploadText'];
export function availableMostTools(owner:boolean) {
  return toolNames.filter(name=>owner || !admin.has(name));
}
export function mostToolDefinition(name:string,owner:boolean) {
  if (!availableMostTools(owner).includes(name)) throw new Fault(403,'PROJECT_SCOPE','Нет доступа к операции.');
  if (name==='uploadText') return {route:null,summary:'Сохранить текст или Markdown',schema:upload};
  const route = routes[name as keyof typeof routes];
  const endpoint:Endpoint = endpoints[route];
  const shape:Record<string,z.ZodType> = {};
  if (route.includes('{id}')) shape.id=z.uuid();
  if (route.includes('{type}')) shape.type=z.string().min(1).max(60);
  if (endpoint.body || endpoint.query) {
    const params = endpoint.body ?? endpoint.query!;
    shape.params = name==='query' ? endpoints['POST /query'].body.omit({projectId:true}) : params;
    if (params.safeParse({}).success) shape.params=shape.params.default({});
  }
  return {route,summary:endpoint.summary,schema:z.strictObject(shape)};
}
export const describeMostTool = (name:string,owner:boolean) => {
  const {summary,schema}=mostToolDefinition(name,owner);
  return {name,summary,input:z.toJSONSchema(schema,{io:'input',unrepresentable:'any'})};
};
