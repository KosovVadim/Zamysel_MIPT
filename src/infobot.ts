import { z } from 'zod';
import { requireMember, sha, type Ctx } from './access.ts';
import { Fault, notFound } from './contract.ts';
import type { Database } from './db.ts';
import type { Graph } from './graph.ts';

// Only this isolated demonstration can accept guest questions. No general API session.
const mediaProject = 'd019e098-cc01-4271-a1c4-4ceea10d86d8';
const nano = '4720a200-3e46-47d4-9529-8cb610269e4a';
const indexing = 'Инфобот · Индексация';
const requestId = z.string().regex(/^[a-f0-9-]{36}$/);
const material = z.strictObject({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(4000)
});
const chatInput = z.union([
  z.strictObject({overview:z.boolean().optional()}),
  z.strictObject({requestId, material}),
  z.strictObject({requestId, question:z.string().trim().min(1).max(300), materialId:z.uuid().optional()})
]);
const marker = 'Инфобот · RAG';

export async function chat(db: Database, graph: Graph, token: string, session: () => Promise<string>,
  body: unknown, _traceId: string,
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
  const parsed = chatInput.safeParse(body);
  if (!parsed.success) throw new Fault(422,'VALIDATION','Проверьте вопрос или заполните название и текст материала.');
  const input = parsed.data;
  if ('overview' in input && input.overview) {
    const docs = await db.query(`select id,title,type,version, left(fields->>'body',10000) as body from objects
      where project_id=$1 and deleted_at is null and type in ('note','shared_context') order by title limit 100`,[projectId]);
    const profile = await graph.get(ctx, projectId, nodeId);
    const materials = profile.links.filter(l => l.relation === 'context' && l.type === 'note');
    return { name:project.name, description:project.description, node:profile.title, purpose:profile.fields.purpose, materials, docs, tasks:[] };
  }
  let submitted: string | undefined;
  if ('requestId' in input) {
    const adding = 'material' in input;
    const focus = adding ? undefined : input.materialId;
    if (focus) {
      const [note] = await db.query(`select id from objects where project_id=$1 and id=$2 and deleted_at is null and type='note'`, [projectId,focus]);
      if (!note) throw notFound();
    }
    submitted = await graph.atomic(ctx, projectId, async once => {
      let materialId = focus;
      if (adding) {
        const {title,body} = input.material;
        const note = await once({op:'create', requestId:'note-'+input.requestId,
          object:{ type:'note', title, fields:{body} }});
        materialId = note.objectId;
      }
      const created = await once({
        requestId: (adding?'index-':'rag-')+input.requestId, op:'create',
        object:{ type:'task', title:adding?'Индексировать: '+input.material.title:input.question,
          fields:{ description:adding?indexing:marker },
          ...(materialId?{links:[{relation:'about',toId:materialId}]}:{}) }
      });
      await once({requestId:'route-'+input.requestId, op:'dispatch', objectId:created.objectId,
        baseVersion:created.version, nodeId});
      return created.objectId;
    });
  }
  const indexes = await db.query(`select t.id,t.fields->>'status' as status,t.fields->>'result' as result,
       d.id as "materialId",d.title,d.version,t.created_at as created,t.updated_at as updated
     from objects t join edges e on e.from_id=t.id and e.relation='routed_to' and e.to_id=$2
     join edges a on a.from_id=t.id and a.relation='about'
     join objects d on d.id=a.to_id and d.project_id=t.project_id and d.deleted_at is null and d.type='note'
     where t.project_id=$1 and t.type='task' and t.deleted_at is null and t.fields->>'description'=$3
     order by t.created_at desc limit 25`, [projectId,nodeId,indexing]);
  const tasks = await db.query(`select t.id,t.title,t.fields->>'status' as status,t.fields->>'result' as result,
       (select json_agg(json_build_object('toId',d.id,'title',d.title,'type',d.type,'relation',a.relation) order by a.relation desc,d.title)
        from edges a join objects d on d.id=a.to_id and d.project_id=t.project_id and d.deleted_at is null
        where a.from_id=t.id and (a.relation='routed_to' or (a.relation='about' and d.type='note'))) as links,
       t.created_at as created,t.updated_at as updated
     from objects t join edges e on e.from_id=t.id and e.relation='routed_to' and e.to_id=$2
     where t.project_id=$1 and t.type='task' and t.deleted_at is null and t.fields->>'description'=$3
     order by t.created_at desc limit 25`, [projectId,nodeId,marker]);
  return { name:project.name, projectId, nodeId, tasks, indexes, submitted };
}
