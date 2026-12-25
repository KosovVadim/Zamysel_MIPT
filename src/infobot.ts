import { requireMember, sha, type Ctx } from './access.ts';
import { Fault, notFound } from './contract.ts';
import type { Database } from './db.ts';
import type { Graph } from './graph.ts';

// Only this isolated demonstration can accept guest questions. No general API session.
const mediaProject = 'd019e098-cc01-4271-a1c4-4ceea10d86d8';
const nano = '4720a200-3e46-47d4-9529-8cb610269e4a';
const marker = 'Инфобот · RAG';

export async function chat(db: Database, graph: Graph, token: string, session: () => Promise<string>,
  input: { question?: string; requestId?: string; overview?: boolean }, traceId: string,
  projectId = mediaProject, nodeId = nano) {
  const [owner] = await db.query<{ user_id: string; memory: string }>(
    `select m.user_id, n.fields->>'memory' as memory from memberships m
     join objects n on n.project_id=m.project_id and n.id=$2 and n.deleted_at is null and n.type='node'
     where m.project_id=$1 and m.role='owner' and m.removed_at is null`, [projectId, nodeId]);
  if (!owner) throw notFound();
  if (token && !owner.memory?.endsWith('· '+sha(token))) throw notFound();
  const ctx: Ctx = { userId: token ? owner.user_id : await session(), channel: 'web' };
  await requireMember(db, ctx, projectId);
  const [project] = await db.query('select name, description from projects where id=$1', [projectId]);
  if (input.overview === true) {
    const docs = await db.query(`select id,title,version, left(fields->>'body',10000) as body from objects
      where project_id=$1 and deleted_at is null and type in ('note','shared_context') order by title limit 100`,[projectId]);
    const profile = await graph.get(ctx, projectId, nodeId);
    return { name:project.name, description:project.description, node:profile.title, purpose:profile.fields.purpose, docs, tasks:[] };
  }
  if (input.question !== undefined) {
    const title = input.question.trim();
    if (!title || title.length > 300 || !input.requestId || !/^[a-f0-9-]{36}$/.test(input.requestId))
      throw new Fault(422, 'VALIDATION', 'Напишите вопрос длиной до 300 символов.');
    const { results: [created] } = await graph.mutate(ctx, projectId, [{
      requestId: 'rag-'+input.requestId, op:'create',
      object:{ type:'task', title, fields:{ description:marker } }
    }], traceId);
    if (!created.ok) throw new Fault(created.status, created.error.code, created.error.message);
    const { results: [assigned] } = await graph.mutate(ctx, projectId, [{
      requestId:'route-'+input.requestId, op:'dispatch', objectId:created.objectId, baseVersion:created.version, nodeId
    }], traceId);
    if (!assigned.ok) throw new Fault(assigned.status, assigned.error.code, assigned.error.message);
  }
  const tasks = await db.query(`select t.id,t.title,t.fields->>'status' as status,t.fields->>'result' as result,
       t.created_at as created,t.updated_at as updated
     from objects t join edges e on e.from_id=t.id and e.relation='routed_to' and e.to_id=$2
     where t.project_id=$1 and t.type='task' and t.deleted_at is null and t.fields->>'description'=$3
     order by t.created_at desc limit 25`, [projectId,nodeId,marker]);
  return { name:project.name, projectId, nodeId, tasks };
}
