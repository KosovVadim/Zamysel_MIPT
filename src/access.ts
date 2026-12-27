// Люди, проекты, членство, приглашения. Идентичность всегда берётся из сессии или токена, роль — из membership.
import { createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Fault, LIMITS, notFound } from './contract.ts';
import type { Database, Sql } from './db.ts';
import { preset } from './preset.ts';

export type Channel = 'web' | 'mcp' | 'system';
export type Ctx = { userId: string; channel: Channel };
export type Member = { memberId: string; role: 'owner' | 'member'; name: string };
export const sha = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex');
export const secret = () => randomBytes(32).toString('base64url');
export const iso = (v: Date | string) => new Date(v).toISOString();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** ID непрозрачен для клиента: неверный формат неотличим от чужого объекта. */
export const uuid = (v: string) => { if (!UUID.test(v)) throw notFound(); return v.toLowerCase(); };
export const isUuid = (v: string) => UUID.test(v);

const kdf = promisify(scrypt) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString('base64url')}.${(await kdf(password, salt, 32)).toString('base64url')}`;
}
async function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split('.').map(p => Buffer.from(p, 'base64url'));
  return timingSafeEqual(await kdf(password, salt, 32), hash);
}
const nobody = hashPassword(secret()); // одинаковое время ответа для неизвестного логина

export async function requireMember(sql: Sql, ctx: Ctx, projectId: string): Promise<Member> {
  const [m] = await sql.query<Member>(`select m.id as "memberId", m.role, u.name from memberships m join users u on u.id = m.user_id
    where m.project_id = $1 and m.user_id = $2 and m.removed_at is null`, [uuid(projectId), ctx.userId]);
  if (!m) throw notFound('Проект не найден или недоступен.');
  return m;
}
export function requireOwner(m: Member) {
  if (m.role !== 'owner') throw new Fault(403, 'FORBIDDEN', 'Это может сделать только владелец проекта.');
}
/** Запись в проект: строка проекта блокируется первой, затем заново проверяется членство. */
// ponytail: записи одного проекта идут по очереди; для сотен одновременных авторов понадобится блокировка по объектам.
export function write<T>(db: Database, ctx: Ctx, projectId: string, fn: (tx: Sql, me: Member) => Promise<T>): Promise<T> {
  return db.transaction(async tx => {
    await tx.query('select id from projects where id = $1 for update', [uuid(projectId)]);
    return fn(tx, await requireMember(tx, ctx, projectId));
  });
}
export async function emit(tx: Sql, e: { projectId: string; objectId?: string; kind: string; version?: number; changes?: unknown[]; actorId: string; channel: Channel }) {
  const [{ seq }] = await tx.query<{ seq: number }>('update projects set seq = seq + 1, updated_at = now() where id = $1 returning seq', [e.projectId]);
  const id = randomUUID();
  await tx.query('insert into events(project_id, seq, id, object_id, kind, version, changes, actor_id, channel) values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)',
    [e.projectId, seq, id, e.objectId ?? null, e.kind, e.version ?? null, JSON.stringify(e.changes ?? []), e.actorId, e.channel]);
  return id;
}

export class Access {
  db: Database; origin: string; #key: string;
  constructor(db: Database, origin: string, key: string) { this.db = db; this.origin = origin; this.#key = key; }

  // ---------- Учётные записи ----------
  async createUser(input: { login: string; name: string; password: string; demo?: boolean }) {
    const id = randomUUID();
    const rows = await this.db.query('insert into users(id, login, name, password_hash, demo) values ($1,$2,$3,$4,$5) on conflict (login) do nothing returning id',
      [id, input.login.trim().toLowerCase(), input.name.trim(), await hashPassword(input.password), input.demo ?? false]);
    if (!rows.length) throw new Fault(409, 'LOGIN_TAKEN', 'Этот логин уже занят. Войдите или выберите другой.');
    return { id, name: input.name.trim(), login: input.login.trim().toLowerCase() };
  }
  async register(input: { token: string; login: string; name: string; password: string }) {
    await this.previewInvite(input.token);
    return this.createUser(input);
  }
  async signInWithProvider(provider: 'github' | 'google', subject: string, name: string) {
    const id = randomUUID();
    const [user] = await this.db.query<{ id: string; name: string; login: string }>(`
      insert into users(id, login, name, auth_provider, auth_subject) values ($1,$2,$3,$4,$5)
      on conflict (auth_provider, auth_subject) do update set auth_subject = excluded.auth_subject
      returning id, name, login`, [id, `${provider}-${id}`, name, provider, subject]);
    return user;
  }
  async login(login: string, password: string) {
    const [u] = await this.db.query<{ id: string; name: string; login: string; password_hash: string | null }>('select id, name, login, password_hash from users where login = $1', [login]);
    if (!await verifyPassword(password, u?.password_hash ?? await nobody) || !u?.password_hash) throw new Fault(401, 'UNAUTHORIZED', 'Неверный логин или пароль.');
    return { id: u.id, name: u.name, login: u.login };
  }
  async openSession(userId: string) {
    const token = secret();
    await this.db.query('delete from sessions where expires_at < now()');
    await this.db.query(`insert into sessions(token_hash, user_id, expires_at) values ($1,$2, now() + make_interval(days => $3))`, [sha(token), userId, LIMITS.sessionDays]);
    return token;
  }
  async sessionUser(token: string | undefined) {
    const [s] = token ? await this.db.query<{ user_id: string }>('select user_id from sessions where token_hash = $1 and expires_at > now()', [sha(token)]) : [];
    if (!s) throw new Fault(401, 'UNAUTHORIZED', 'Войдите в «Замысел».');
    return s.user_id;
  }
  async closeSession(token: string | undefined) { if (token) await this.db.query('delete from sessions where token_hash = $1', [sha(token)]); }
  async me(userId: string) {
    const [user] = await this.db.query<{ id: string; name: string; login: string }>('select id, name, login from users where id = $1', [userId]);
    const connections = await this.db.query(`select g.id, c.name, g.created_at, g.last_used_at from oauth_grants g join oauth_clients c on c.id = g.client_id
      where g.user_id = $1 and not g.revoked and exists (select 1 from oauth_tokens t where t.grant_id = g.id and not t.refresh_used and t.refresh_expires_at > now())
      order by g.created_at desc limit 50`, [userId]);
    return { user, mcpUrl: `${this.origin}/mcp`, connections: connections.map(c => ({ id: c.id, name: c.name, createdAt: iso(c.created_at), lastUsedAt: c.last_used_at && iso(c.last_used_at) })) };
  }
  async disconnect(userId: string, id: string) {
    const rows = await this.db.query('update oauth_grants set revoked = true where id = $1 and user_id = $2 returning id', [uuid(id), userId]);
    if (!rows.length) throw notFound('Подключение не найдено.');
    return { ok: true as const };
  }

  // ---------- Проекты ----------
  async listProjects(userId: string, cursor?: string, limit = LIMITS.list) {
    const offset = cursor ? Number(Buffer.from(cursor, 'base64url').toString()) : 0;
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Fault(422, 'VALIDATION', 'Некорректный курсор.');
    const rows = await this.db.query(`select p.id, p.name, p.icon, p.updated_at, p.demo, m.role, p.description, p.seq,
      (select count(*)::int from events e where e.project_id=p.id and e.seq>m.seen_seq and (e.actor_id<>m.id or e.channel='mcp')) as unread,
      (select count(*)::int from objects o where o.project_id=p.id and o.deleted_at is null and o.type='task') as tasks,
      (select count(*)::int from memberships a where a.project_id=p.id and a.removed_at is null) as people from projects p join memberships m on m.project_id = p.id
      where m.user_id = $1 and m.removed_at is null order by p.name, p.id limit $2 offset $3`, [userId, limit + 1, offset]);
    return { items: rows.slice(0, limit).map(p => ({ id: p.id, name: p.name, icon: p.icon, updatedAt: iso(p.updated_at), role: p.role, demo: p.demo, description:p.description, tasks:p.tasks, people:p.people, unread:p.unread, seq:p.seq })),
      nextCursor: rows.length > limit ? Buffer.from(String(offset + limit)).toString('base64url') : null };
  }
  /** id выводится из пользователя и requestId, поэтому повтор запроса не создаёт второй проект. */
  async createProject(ctx: Ctx, input: { name: string; icon?:string; description?:string; preset?: string; requestId: string; demo?: boolean }) {
    const h = createHmac('sha256', this.#key).update(JSON.stringify(['project', ctx.userId, input.requestId])).digest('hex');
    const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
    await this.db.transaction(async tx => {
      const created = await tx.query('insert into projects(id, name, icon, preset, demo, description) values ($1,$2,$3,$4,$5,$6) on conflict (id) do nothing returning id',
        [id, input.name, input.icon ?? [...input.name][0].toUpperCase(), input.preset ?? null, input.demo ?? false, input.description ?? '']);
      if (!created.length) {
        const [p] = await tx.query<{ name: string; preset: string | null }>('select name, preset from projects where id = $1', [id]);
        if (p.name !== input.name || p.preset !== (input.preset ?? null)) throw new Fault(409, 'IDEMPOTENCY_MISMATCH', 'Этот requestId уже использован для другого проекта.');
        return;
      }
      await tx.query(`insert into memberships(id, project_id, user_id, role) values ($1,$2,$3,'owner')`, [randomUUID(), id, ctx.userId]);
    });
    await this.installPreset(id);
    const [p] = (await this.db.query('select p.*, m.role from projects p join memberships m on m.project_id = p.id where p.id = $1 and m.user_id = $2 and m.removed_at is null', [id, ctx.userId]));
    if (!p) throw notFound('Проект не найден или недоступен.');
    return { id, name: p.name, icon: p.icon, updatedAt: iso(p.updated_at), role: p.role, demo: p.demo };
  }
  /** Идемпотентно: не трогает уже существующие типы и представления, в том числе расширенные владельцем. */
  async installPreset(projectId: string) {
    const [p] = await this.db.query<{ preset: string | null }>('select preset from projects where id = $1', [projectId]);
    const { types, views } = preset(p.preset);
    await this.db.transaction(async tx => {
      for (const [type, definition] of Object.entries(types)) {
        await tx.query('insert into schemas(project_id, type, version, definition) values ($1,$2,1,$3::json) on conflict do nothing', [projectId, type, JSON.stringify(definition)]);
      }
      for (const [i, v] of views.entries()) {
        await tx.query('insert into views(project_id, id, position, definition) values ($1,$2,$3,$4::json) on conflict do nothing', [projectId, v.id, i, JSON.stringify(v)]);
      }
    });
  }

  // ---------- Команда ----------
  async members(ctx: Ctx, projectId: string) {
    await requireMember(this.db, ctx, projectId);
    const rows = await this.db.query(`select m.id as "memberId", u.name as "displayName", m.role from memberships m join users u on u.id = m.user_id
      where m.project_id = $1 and m.removed_at is null order by m.role desc, m.created_at, m.id`, [projectId]);
    return { items: rows.map(r => ({ memberId: r.memberId, displayName: r.displayName, avatarUrl: null, role: r.role })), nextCursor: null };
  }
  /** Не переданные поля остаются прежними. */
  updateProject(ctx: Ctx, projectId: string, data: {name?:string; description?:string; icon?:string}) {
    return write(this.db, ctx, projectId, async (tx, me) => {
      requireOwner(me);
      await tx.query('update projects set name=coalesce($2,name), description=coalesce($3,description), icon=coalesce($4,icon), updated_at=now() where id=$1',
        [projectId, data.name ?? null, data.description ?? null, data.icon ?? null]);
      return {ok:true as const};
    });
  }
  async seen(ctx:Ctx, projectId:string, seq:number) {
    await this.db.query(`update memberships m set seen_seq=greatest(seen_seq, least(p.seq,$3)) from projects p
      where m.project_id=p.id and p.id=$1 and m.user_id=$2 and m.removed_at is null`,[uuid(projectId),ctx.userId,seq]);
    return {ok:true as const};
  }
  revokeShared(ctx:Ctx, projectId:string) {
    return write(this.db,ctx,projectId,async (tx,me)=>{
      requireOwner(me);
      await tx.query('update invitations set revoked_at=now() where project_id=$1 and shared and revoked_at is null',[projectId]);
      return {ok:true as const};
    });
  }
  invite(ctx: Ctx, projectId: string, requestId: string, shared=false) {
    return write(this.db, ctx, projectId, async (tx, me) => {
      requireOwner(me);
      // Токен выводится серверным ключом: повтор запроса вернёт ту же ссылку, а в базе останется только хеш.
      const token = createHmac('sha256', this.#key).update(JSON.stringify([shared ? 'shared' : 'invite', projectId, me.memberId, requestId])).digest('base64url');
      await tx.query(`insert into invitations(id, project_id, created_by, token_hash, expires_at, shared) values ($1,$2,$3,$4, now() + make_interval(hours => $5),$6) on conflict (token_hash) do nothing`,
        [randomUUID(), projectId, me.memberId, sha(token), LIMITS.inviteHours, shared]);
      const [i] = await tx.query<{ id: string; expires_at: Date }>('select id, expires_at from invitations where token_hash = $1', [sha(token)]);
      return { inviteId: i.id, url: `${this.origin}/?card=${i.id}#invite=${token}`, expiresAt: iso(i.expires_at) };
    });
  }
  revokeInvite(ctx: Ctx, projectId: string, id: string) {
    return write(this.db, ctx, projectId, async (tx, me) => {
      requireOwner(me);
      const rows = await tx.query('update invitations set revoked_at = coalesce(revoked_at, now()) where id = $1 and project_id = $2 returning id', [uuid(id), projectId]);
      if (!rows.length) throw notFound('Приглашение не найдено.');
      return { ok: true as const };
    });
  }
  async previewInvite(token: string) {
    const [i] = await this.db.query(`select p.name, u.name as inviter, i.expires_at from invitations i join projects p on p.id = i.project_id
      join memberships m on m.id = i.created_by join users u on u.id = m.user_id
      where i.token_hash = $1 and i.revoked_at is null and i.used_at is null and i.expires_at > now() and m.removed_at is null`, [sha(token)]);
    if (!i) throw gone();
    return { projectName: i.name as string, invitedBy: i.inviter as string, expiresAt: iso(i.expires_at) };
  }
  async acceptInvite(ctx: Ctx, token: string) {
    const [found] = await this.db.query<{ project_id: string }>('select project_id from invitations where token_hash = $1', [sha(token)]);
    if (!found) throw gone();
    const projectId = found.project_id;
    return this.db.transaction(async tx => {
      await tx.query('select id from projects where id = $1 for update', [projectId]);
      const [i] = await tx.query(`select i.id, i.shared, i.created_at, i.used_by, i.used_at, (i.revoked_at is null and i.expires_at > now() and m.removed_at is null) as valid
        from invitations i join memberships m on m.id = i.created_by where i.token_hash = $1`, [sha(token)]);
      const [mine] = await tx.query<{ id: string; removed_at: Date | null }>('select id, removed_at from memberships where project_id = $1 and user_id = $2', [projectId, ctx.userId]);
      // Действующий участник просто возвращается в проект и не тратит чужую ссылку.
      if (mine && !mine.removed_at) return { projectId, memberId: mine.id };
      if (!i?.valid || i.used_at || (mine?.removed_at && i.shared && mine.removed_at >= (i.created_at as Date))) throw gone();
      const memberId = mine?.id ?? randomUUID();
      if (mine) await tx.query(`update memberships set removed_at = null, role = 'member' where id = $1`, [memberId]);
      else await tx.query(`insert into memberships(id, project_id, user_id, role) values ($1,$2,$3,'member')`, [memberId, projectId, ctx.userId]);
      if (!i.shared) await tx.query('update invitations set used_at = now(), used_by = $2 where id = $1', [i.id, ctx.userId]);
      await emit(tx, { projectId, kind: 'member_joined', actorId: memberId, channel: ctx.channel });
      return { projectId, memberId };
    });
  }
  removeMember(ctx: Ctx, projectId: string, id: string) {
    return write(this.db, ctx, projectId, async (tx, me) => {
      requireOwner(me);
      const [m] = await tx.query<{ role: string; name: string }>(`select m.role, u.name from memberships m join users u on u.id = m.user_id
        where m.id = $1 and m.project_id = $2 and m.removed_at is null`, [uuid(id), projectId]);
      if (!m) throw notFound('Участник не найден.');
      if (m.role === 'owner') {
        const [{ n }] = await tx.query<{ n: number }>(`select count(*)::int as n from memberships where project_id = $1 and role = 'owner' and removed_at is null`, [projectId]);
        if (n < 2) throw new Fault(409, 'LAST_OWNER', 'Нельзя удалить единственного владельца проекта.');
      }
      await tx.query('update memberships set removed_at = now() where id = $1', [id]);
      await emit(tx, { projectId, kind: 'member_removed', actorId: me.memberId, channel: ctx.channel, changes: [{ path: 'member', from: m.name, to: null }] });
      return { ok: true as const };
    });
  }
  setTrustedSources(ctx: Ctx, projectId: string, sources: string[]) {
    return write(this.db, ctx, projectId, async (tx, me) => {
      requireOwner(me);
      await tx.query('update projects set trusted_sources = $2::text[] where id = $1', [projectId, [...new Set(sources)]]);
      return { ok: true as const };
    });
  }
}
const gone = () => new Fault(410, 'INVITE_GONE', 'Приглашение истекло, отозвано или уже использовано. Попросите владельца прислать новую ссылку.');
