import { z } from 'zod';
import { requireMember, sha, type Ctx } from './access.ts';
import { Fault, notFound } from './contract.ts';
import type { Database } from './db.ts';
import { nodeStatus } from './nodes.ts';
import type { Graph } from './graph.ts';

// Only this isolated demonstration can accept guest questions. No general API session.
const mediaProject = 'd019e098-cc01-4271-a1c4-4ceea10d86d8';
const nano = '4720a200-3e46-47d4-9529-8cb610269e4a';
// A configured deployment has its own pair and a revocable guest credential.
// A project's editable memory is never an access control in a new installation.
export function infobotConfig(env = process.env) {
  if (env.INFOBOT_GUEST_HASH && !/^[a-f0-9]{64}$/.test(env.INFOBOT_GUEST_HASH))
    throw Error('INFOBOT_GUEST_HASH должен содержать 64 символа SHA-256 в нижнем регистре.');
  if (!env.INFOBOT_PROJECT_ID && !env.INFOBOT_NODE_ID)
    return {projectId:mediaProject, nodeId:nano};
  const pair = z.tuple([z.uuid(),z.uuid()]).safeParse([env.INFOBOT_PROJECT_ID,env.INFOBOT_NODE_ID]);
  if (!pair.success) throw Error('Задайте UUID в INFOBOT_PROJECT_ID и INFOBOT_NODE_ID вместе.');
  return {projectId:pair.data[0].toLowerCase(), nodeId:pair.data[1].toLowerCase()};
}
const indexing = 'Инфобот · Индексация';
const requestId = z.string().regex(/^[a-f0-9-]{36}$/);
const material = z.strictObject({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(4000)
});
const chatInput = z.union([
  z.strictObject({overview:z.boolean().optional()}),
  z.strictObject({requestId, material}),
  z.strictObject({requestId, reindexId:z.uuid()}),
  z.strictObject({requestId, previousId:z.uuid().optional(), question:z.string().trim().min(1).max(300), materialId:z.uuid().optional()})
]);
export const questionMarker = 'Инфобот · RAG';
export const isChatJob = (description: unknown) => description === questionMarker || description === indexing;

// A deleted or unlinked note disappears from graph.get(). Preserve the original
// scope so the agent can stop instead of searching the whole project by accident.
export async function chatScope(db: Database, taskId: string) {
  const [original] = await db.query<{links:{relation:string;toId:string}[]}>(
    "select snapshot->'links' as links from revisions where object_id=$1 and version=1", [taskId]);
  if (!original) return { unavailable:true };
  return {
    materialId:original.links.find(link=>link.relation==='about')?.toId,
    previousId:original.links.find(link=>link.relation==='mentions')?.toId,
  };
}

export async function chat(db: Database, graph: Graph, token: string, session: () => Promise<string>,
  body: unknown, _traceId: string,
  projectId = infobotConfig().projectId, nodeId = infobotConfig().nodeId,
  chargeQueue?: (kind: 'question' | 'material') => void) {
  const [owner] = await db.query<{ user_id: string; memory: string }>(
    `select m.user_id, n.fields->>'memory' as memory from memberships m
     join objects n on n.project_id=m.project_id and n.id=$2 and n.deleted_at is null and n.type='node'
     where m.project_id=$1 and m.role='owner' and m.removed_at is null`, [projectId, nodeId]);
  if (!owner) throw notFound();
  if (token) {
    const hash = process.env.INFOBOT_GUEST_HASH;
    const valid = hash !== undefined ? hash === sha(token) :
      !process.env.INFOBOT_PROJECT_ID && owner.memory?.endsWith('· '+sha(token));
    if (!valid) throw notFound();
  }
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
    const reindex = 'reindexId' in input;
    const focus = adding ? undefined : reindex ? input.reindexId : input.materialId;
    const previous = 'question' in input && input.previousId;
    let materialTitle = '';
    if (previous) {
      // Only a completed question in this chat is eligible. A change of scope
      // starts a fresh conversation, so a focused query cannot import other notes.
      const [parent] = await db.query(`select t.id from objects t
        join edges r on r.from_id=t.id and r.relation='routed_to' and r.to_id=$2
        where t.project_id=$1 and t.type='task' and t.id=$3 and t.deleted_at is null
          and t.fields->>'description'=$4 and t.fields->>'status'='done'
          and not exists (select 1 from edges a where a.from_id=t.id and a.relation='about' and a.to_id is distinct from $5::uuid)
          and ($5::uuid is null or exists(select 1 from edges a where a.from_id=t.id and a.relation='about' and a.to_id=$5))`,
        [projectId,nodeId,previous,questionMarker,focus??null]);
      const scope = parent && await chatScope(db,previous);
      if (!scope || scope.unavailable || scope.materialId !== focus)
        throw notFound('Выберите завершённый вопрос по тому же материалу.');
    }
    if (focus) {
      const [note] = await db.query(`select id,title from objects where project_id=$1 and id=$2 and deleted_at is null and type='note'`, [projectId,focus]);
      if (!note) throw notFound();
      materialTitle = note.title;
    }
    // Only authorized, validated submissions can consume the shared queue budget.
    chargeQueue?.(adding || reindex ? 'material' : 'question');
    submitted = await graph.atomic(ctx, projectId, async once => {
      let materialId = focus;
      if (adding) {
        const {title,body} = input.material;
        const note = await once({op:'create', requestId:'note-'+input.requestId,
          object:{ type:'note', title, fields:{body} }});
        materialId = note.objectId;
      }
      const created = await once({
        requestId: (adding||reindex?'index-':'rag-')+input.requestId, op:'create',
        object:{ type:'task', title:adding||reindex?'Индексировать: '+(adding?input.material.title:materialTitle.slice(0,120)):input.question,
          fields:{ description:adding||reindex?indexing:questionMarker },
          links:[
            ...(materialId?[{relation:'about',toId:materialId}]:[]),
            ...(previous?[{relation:'mentions',toId:previous}]:[])
          ] }
      });
      await once({requestId:'route-'+input.requestId, op:'dispatch', objectId:created.objectId,
        baseVersion:created.version, nodeId});
      return created.objectId;
    });
  }
  const notes = await db.query(`select id,title,version from objects where project_id=$1
      and deleted_at is null and type='note' order by updated_at desc,id limit 100`, [projectId]);
  const indexes = await db.query(`select t.id,t.fields->>'status' as status,t.fields->>'result' as result,
       d.id as "materialId",d.title,d.version,t.created_at as created,t.updated_at as updated
     from objects t join edges e on e.from_id=t.id and e.relation='routed_to' and e.to_id=$2
     join edges a on a.from_id=t.id and a.relation='about'
     join objects d on d.id=a.to_id and d.project_id=t.project_id and d.deleted_at is null and d.type='note'
     where t.project_id=$1 and t.type='task' and t.deleted_at is null and t.fields->>'description'=$3
     order by t.created_at desc,t.id limit 100`, [projectId,nodeId,indexing]);
  const tasks = await db.query(`select t.id,t.title,t.fields->>'status' as status,t.fields->>'result' as result,
       (select json_agg(json_build_object('toId',d.id,'title',d.title,'type',d.type,'relation',a.relation) order by a.relation desc,d.title)
        from edges a join objects d on d.id=a.to_id and d.project_id=t.project_id and d.deleted_at is null
        where a.from_id=t.id and (a.relation='routed_to' or (a.relation='about' and d.type='note')
          or (a.relation='mentions' and d.type='task' and d.fields->>'description'=$3))) as links,
       t.created_at as created,t.updated_at as updated
     from objects t join edges e on e.from_id=t.id and e.relation='routed_to' and e.to_id=$2
     where t.project_id=$1 and t.type='task' and t.deleted_at is null and t.fields->>'description'=$3
     order by t.created_at desc limit 25`, [projectId,nodeId,questionMarker]);
  const status = await nodeStatus(db, ctx, projectId, nodeId);
  const worker = status.connection;
  return { name:project.name, projectId, nodeId, tasks, notes, indexes, submitted,
    active:status.active, worker:worker && {online:worker.online, state:worker.state, seenAt:worker.seenAt} };
}
