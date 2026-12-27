import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { nodeWebhookSender } from '@modelcontextprotocol/server/ext/events/node';
import { z } from 'zod';
import type { Database } from './db.ts';

const name = 'task.deadline_changed';
const args = z.strictObject({ projectId: z.uuid() });
const schema = (properties: Record<string, object>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const idField = { type: 'string', format: 'uuid' };
const descriptor = {
  name,
  description: 'Коллега изменил срок назначенной мне задачи. Получи актуальную карточку через query mode=get.',
  delivery: ['webhook'],
  inputSchema: schema({ projectId: idField }),
  payloadSchema: schema({ projectId: idField, taskId: idField, version: { type: 'integer' } }),
};
const endpoint = z.object({
  name: z.literal(name),
  arguments: args,
  delivery: z.object({
    mode: z.literal('webhook'),
    url: z.string().max(2048).url(),
    secret: z.string().max(128).optional(),
  }),
});
const eventDigest = (v: string) => createHash('sha256').update(v).digest();
type Destination = { url: string; secret: string };
type Principal = { userId: string; grantId: string };

export function deadlineEvents(db: Database, appSecret: string, send = nodeWebhookSender()) {
  // Protect both the signing key and the callback path at rest.
  const key = eventDigest('deadline-events:v1:' + appSecret);
  function seal(id: string, destination: Destination) {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(id));
    const data = Buffer.concat([cipher.update(JSON.stringify(destination)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
  }
  function unseal(id: string, encoded: string): Destination {
    const data = Buffer.from(encoded, 'base64'),
      cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    cipher.setAAD(Buffer.from(id));
    cipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString());
  }
  async function post(id: string, d: Destination, eventId: string, payload: object) {
    const body = JSON.stringify(payload),
      stamp = String(Math.floor(Date.now() / 1000));
    const sig = createHmac('sha256', Buffer.from(d.secret.slice(6), 'base64'))
      .update(eventId + '.' + stamp + '.' + body)
      .digest('base64');
    return send({
      url: d.url,
      body,
      trusted: false,
      signal: AbortSignal.timeout(5500),
      headers: {
        'content-type': 'application/json',
        'webhook-id': eventId,
        'webhook-timestamp': stamp,
        'webhook-signature': 'v1,' + sig,
        'x-mcp-subscription-id': id,
      },
    });
  }
  async function rpc(actor: Principal, method: string, params: unknown) {
    const invalid = { error: { code: -32602, message: 'Invalid event subscription' } };
    if (method === 'events/list') return { result: { events: [descriptor] } };
    if (method !== 'events/subscribe' && method !== 'events/unsubscribe')
      return { error: { code: -32601, message: 'Unknown event method' } };
    const parsed = endpoint.safeParse(params);
    if (!parsed.success) return invalid;
    const {
      arguments: { projectId },
      delivery: { url, secret },
    } = parsed.data;
    const dest = new URL(url);
    if (dest.protocol !== 'https:' || dest.username || dest.password || dest.hash || dest.port) return invalid;
    const id = eventDigest(JSON.stringify([actor.grantId, name, projectId, url])).toString('hex');
    if (method === 'events/unsubscribe') {
      await db.query('delete from deadline_subscriptions where id=$1 and grant_id=$2', [id, actor.grantId]);
      return { result: {} };
    }
    if (!secret || !/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret)) return invalid;
    const bytes = Buffer.from(secret.slice(6), 'base64');
    if (bytes.length < 24 || bytes.length > 64 || bytes.toString('base64') !== secret.slice(6)) return invalid;
    const [member] = await db.query('select id from memberships where project_id=$1 and user_id=$2 and removed_at is null', [
      projectId,
      actor.userId,
    ]);
    if (!member) return invalid;
    const challenge = randomBytes(32).toString('hex');
    try {
      const res = await post(id, { url, secret }, randomUUID(), { type: 'verification', challenge });
      if (
        !('status' in res) ||
        res.status < 200 ||
        res.status >= 300 ||
        !timingSafeEqual(eventDigest(JSON.parse(res.body).challenge), eventDigest(challenge))
      )
        throw Error();
    } catch {
      return { error: { code: -32015, message: 'Callback verification failed', data: { reason: 'challenge_failed' } } };
    }
    const refreshBefore = new Date(Date.now() + 7 * 86400000).toISOString();
    await db.query(
      `insert into deadline_subscriptions(id,grant_id,member_id,destination,last_seq,expires_at)
      select $1,$2,$3,$4,p.seq,$5 from projects p where p.id=$6
      on conflict(id) do update set destination=excluded.destination,expires_at=excluded.expires_at,
      last_seq=case when deadline_subscriptions.expires_at<=now() then excluded.last_seq else deadline_subscriptions.last_seq end`,
      [id, actor.grantId, member.id, seal(id, { url, secret }), refreshBefore, projectId],
    );
    return { result: { id, refreshBefore, cursor: null, truncated: false } };
  }

  // The committed project log doubles as a durable queue. Lease one subscriber per worker.
  async function drain() {
    await db.query(`delete from deadline_subscriptions s where expires_at<=now()
      or not exists(select 1 from memberships m where m.id=s.member_id and m.removed_at is null)
      or not exists(select 1 from oauth_grants g join oauth_tokens t on t.grant_id=g.id
        where g.id=s.grant_id and not g.revoked and t.refresh_expires_at>now() and not t.refresh_used)`);
    for (let i = 0; i < 32; i++) {
      const lease = randomUUID();
      const [s] = await db.query(
        `update deadline_subscriptions set lease=$1,next_try=now()+interval '30 seconds'
        where id=(select s.id from deadline_subscriptions s join memberships m on s.member_id=m.id
          join projects p on p.id=m.project_id where s.next_try<=now() and p.seq>s.last_seq
          order by s.next_try limit 1 for update of s skip locked) returning *`,
        [lease],
      );
      if (!s) return;
      const [row] = await db.query(
        `select m.project_id,p.seq as head, hit.* from memberships m join projects p on p.id=m.project_id
        join oauth_grants g on g.id=$3 and g.user_id=m.user_id and not g.revoked
        left join lateral (select e.id,e.seq,e.object_id,e.version,e.created_at from events e
          join objects o on o.id=e.object_id join revisions r on r.object_id=o.id and r.version=e.version
          where e.project_id=m.project_id and e.seq>$2 and e.actor_id<>m.id and e.kind='updated'
          and o.type='task' and o.deleted_at is null and o.fields->>'assigneeId'=m.id::text
          and r.snapshot->'fields'->>'assigneeId'=m.id::text
          and e.changes @> '[{"path":"fields.dueDate"}]'::jsonb order by e.seq limit 1) hit on true
        where m.id=$1 and m.removed_at is null and exists(select 1 from deadline_subscriptions where lease=$4 and expires_at>now())`,
        [s.member_id, s.last_seq, s.grant_id, lease],
      );
      if (!row) continue;
      if (row.id) {
        let status = 0;
        try {
          const res = await post(s.id, unseal(s.id, s.destination), row.id, {
            eventId: row.id,
            name,
            timestamp: new Date(row.created_at).toISOString(),
            data: { projectId: row.project_id, taskId: row.object_id, version: row.version },
            cursor: null,
          });
          if ('status' in res) status = res.status;
        } catch {
          /* retry without logging secrets */
        }
        if (status === 410) {
          await db.query('delete from deadline_subscriptions where id=$1 and lease=$2', [s.id, lease]);
          continue;
        }
        if (status < 200 || status >= 300) {
          await db.query(
            "update deadline_subscriptions set attempts=attempts+1,next_try=now()+$3::int*interval '1 second' where id=$1 and lease=$2",
            [s.id, lease, Math.min(3600, 10 * 2 ** Math.min(s.attempts, 9))],
          );
          continue;
        }
      }
      await db.query('update deadline_subscriptions set last_seq=$3,next_try=now(),attempts=0 where id=$1 and lease=$2', [
        s.id,
        lease,
        row.seq ?? row.head,
      ]);
    }
  }
  return { rpc, drain };
}
