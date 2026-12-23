import { validateFileSource } from './file-source.js';
import { randomUUID } from 'node:crypto';
import type { Database, Sql } from './db.js';
import { Fault, hashToken, newToken, validatePath, validateText, parseTasks, checkVersion, AGENT_TEMPLATE, type Task } from './domain.js';
import type { BlobStore } from './storage.js';
import { MAX_READABLE_BYTES, readAttachmentText } from './attachment-text.js';

export type Credential = { id: string; project_id: string | null; role: 'bootstrap' | 'admin' | 'member'; name: string; revoked: boolean };
export type Doc = { path: string; body: string; version: number; deleted: boolean };
type FileRow = { path: string; object_key: string | null; size: number; mime: string; version: number; deleted: boolean };

export class Service {
  constructor(public db: Database, public blobs: BlobStore, public gatewayUrl: string, public oauthResource = gatewayUrl ? new URL(gatewayUrl).origin+'/mcp' : '') {}

  async authenticate(token: string, sql: Sql = this.db): Promise<Credential> {
    if(/^zam_oauth_[A-Za-z0-9_-]{43}$/.test(token)) {
      const [c]=await sql.query<Credential>(`select c.id,c.project_id,c.role,c.name,c.revoked from z_oauth_tokens t
        join z_oauth_grants g on g.id=t.grant_id join z_credentials c on c.id=g.credential_id
        join z_credentials owner on owner.id=g.owner_id
        join z_web_access a on a.owner_id=g.owner_id and a.credential_id=c.id
        where t.access_hash=$1 and t.expires_at>now() and not g.revoked and not c.revoked and not owner.revoked and g.resource=$2`,[hashToken(token),this.oauthResource]);
      if(!c)throw new Fault('UNAUTHORIZED','OAuth-доступ истёк или отозван.',{},401);return c;
    }
    if (!/^zam_[A-Za-z0-9_-]{43}$/.test(token)) throw new Fault('UNAUTHORIZED', 'Нужен действующий bearer-токен.', {}, 401);
    const [c] = await sql.query<Credential>('select id,project_id,role,name,revoked from z_credentials where token_hash=$1', [hashToken(token)]);
    if (!c || c.revoked) throw new Fault('UNAUTHORIZED', 'Доступ отсутствует или отозван.', {}, 401);
    return c;
  }

  private async resolveProject(token: string, projectId: string, sql: Sql = this.db) {
    const identity = await this.authenticate(token, sql);
    if (identity.project_id === projectId) return identity;
    if (identity.role === 'bootstrap' && token.startsWith('zam_oauth_')) {
      const [credential] = await sql.query<Credential>(`select c.id,c.project_id,c.role,c.name,c.revoked
        from z_credentials c join z_web_access a on a.credential_id=c.id
        where a.owner_id=$1 and c.project_id=$2 and not c.revoked
        order by (c.role='admin') desc,c.id limit 1`, [identity.id, projectId]);
      if (credential) return credential;
    }
    throw new Fault('FORBIDDEN', 'Этот доступ не относится к проекту.', {}, 403);
  }

  async listProjects(token: string) {
    const identity = await this.authenticate(token);
    const projects = await this.db.query(`select distinct on(p.id) p.id,p.name,c.role
      from z_projects p join z_credentials c on c.project_id=p.id
      where not c.revoked and (c.id=$1 or ($2='bootstrap' and exists(
        select 1 from z_web_access a where a.owner_id=$1 and a.credential_id=c.id)))
      order by p.id,(c.role='admin') desc,c.id`, [identity.id, identity.role]);
    return { projects, canCreate: identity.role === 'bootstrap' };
  }

  private async scoped<T>(token: string, projectId: string, fn: (tx: Sql, c: Credential, revision: number) => Promise<T>): Promise<T> {
    // First reject cross-project IDs without revealing existence.
    await this.resolveProject(token, projectId);
    return this.db.transaction(async tx => {
      const [p] = await tx.query<{ revision: number }>('select revision from z_projects where id=$1 for update', [projectId]);
      if (!p) throw new Fault('FORBIDDEN', 'Проект недоступен.', {}, 403);
      // Recheck after lock: concurrent revocation cannot be bypassed by an
      // already authenticated request waiting on the project transaction.
      const c = await this.resolveProject(token, projectId, tx);
      return fn(tx, c, p.revision);
    });
  }
  private admin(c: Credential) {
    if (c.role !== 'admin') throw new Fault('FORBIDDEN', 'Только админ проекта может выполнить эту операцию.', {}, 403);
  }
  private async changed(tx: Sql, project: string, path: string, deleted = false) {
    const [p] = await tx.query<{ revision: number }>('update z_projects set revision=revision+1 where id=$1 returning revision', [project]);
    await tx.query('insert into z_changes(project_id,revision,path,deleted) values($1,$2,$3,$4)', [project,p.revision,path,deleted]);
    return p.revision;
  }
  async createProject(token: string, name: string, context: string) {
    validateText(context);
    return this.db.transaction(async tx => {
      const initial = await this.authenticate(token, tx);
      await tx.query('select id from z_credentials where id=$1 for update', [initial.id]);
      const creator = await this.authenticate(token, tx);
      if (creator.role !== 'bootstrap') throw new Fault('FORBIDDEN', 'Создание проекта доступно через подключение владельца.', {}, 403);
      const projectId = randomUUID(), credentialId = randomUUID(), adminToken = newToken();
      await tx.query('insert into z_projects(id,name) values($1,$2)', [projectId,name]);
      await tx.query("insert into z_credentials(id,project_id,name,role,token_hash) values($1,$2,$3,'admin',$4)", [credentialId,projectId,creator.name,hashToken(adminToken)]);
      for (const [path,body] of [['context.md',context],[`agents/${credentialId}.md`,AGENT_TEMPLATE]]) {
        const version = await this.changed(tx,projectId,path);
        await tx.query('insert into z_documents(project_id,path,body,version) values($1,$2,$3,$4)', [projectId,path,body,version]);
      }
      await this.changed(tx,projectId,`members/${credentialId}`);
      await tx.query('insert into z_web_access(owner_id,credential_id) values($1,$2)', [creator.id, credentialId]);
      return { projectId, credentialId, adminToken, ownPath: `agents/${credentialId}.md`, notice: 'Сохраните токен в менеджере секретов. Он показан один раз.' };
    });
  }
  private listMembers(tx: Sql, project: string) {
    return tx.query(`select c.id,c.name,c.role,c.revoked,
        exists(select 1 from z_oauth_grants g join z_oauth_tokens t on t.grant_id=g.id
          where g.credential_id=c.id and not g.revoked
          and (t.expires_at>now() or (not t.refresh_used and t.refresh_expires_at>now()))) as "mcpConnected",
        exists(select 1 from z_changes ch where ch.project_id=c.project_id
          and ch.path='agents/'||c.id::text||'.md' offset 1) as "hasUpdates"
        from z_credentials c where c.project_id=$1 order by c.created_at,c.id`, [project]);
  }

  async members(token: string, project: string, action: 'list'|'add'|'revoke', name?: string, memberId?: string) {
    return this.scoped(token,project,async (tx,c) => {
      if (action === 'list') return { members: await this.listMembers(tx, project) };
      this.admin(c);
      if (action === 'revoke') {
        if (!memberId || memberId === c.id) throw new Fault('INVALID_MEMBER', 'Укажите ID другого участника.');
        const rows = await tx.query("update z_credentials set revoked=true where id=$1 and project_id=$2 and role='member' returning id", [memberId,project]);
        if (!rows.length) throw new Fault('NOT_FOUND', 'Участник не найден.', {}, 404);
        await this.changed(tx,project,`members/${memberId}`);
        return { revoked: memberId };
      }
      if (!name?.trim() || name.length > 120) throw new Fault('INVALID_MEMBER', 'Нужно имя длиной 1–120 символов.');
      return this.addMember(tx,project,name);
    });
  }
  private async addMember(tx:Sql,project:string,name:string) {
    const id=randomUUID(),accessToken=newToken(),path=`agents/${id}.md`;
    await tx.query("insert into z_credentials(id,project_id,name,role,token_hash) values($1,$2,$3,'member',$4)",[id,project,name,hashToken(accessToken)]);
    const version=await this.changed(tx,project,path);
    await tx.query('insert into z_documents(project_id,path,body,version) values($1,$2,$3,$4)',[project,path,AGENT_TEMPLATE,version]);
    await this.changed(tx,project,`members/${id}`);
    return {projectId:project,memberId:id,accessToken,ownPath:path,version,notice:'Сохраните токен: повторно получить его нельзя.'};
  }
  private listInvitations(tx: Sql, project: string) {
    return tx.query(`select i.id,i.name,i.member_id,i.expires_at,i.used_at,i.revoked,
        case when i.revoked then 'revoked' when i.used_at is not null then 'used' when i.expires_at<=now() then 'expired' else 'pending' end as status
        from z_invitations i where i.project_id=$1 order by i.created_at desc limit 200`,[project]);
  }

  async invitations(token:string,project:string,args:{action:'list'|'create'|'renew'|'revoke';name?:string;memberId?:string;id?:string;requestKey?:string}) {
    return this.scoped(token,project,async(tx,c)=>{
      this.admin(c);
      if (args.action === 'list') return { invitations: await this.listInvitations(tx, project) };
      if(args.action==='revoke'){
        if(!args.id)throw new Fault('INVALID_INVITATION','Укажите приглашение.');
        const r=await tx.query('update z_invitations set revoked=true where id=$1 and project_id=$2 returning id',[args.id,project]);
        if(!r.length)throw new Fault('NOT_FOUND','Приглашение не найдено.',{},404);return {revoked:args.id};
      }
      // A retry can recover the same link without storing its plaintext or creating a duplicate.
      let code = newToken().slice(4);
      if (args.requestKey !== undefined) {
        if (typeof args.requestKey !== 'string' || !/^[a-f0-9]{64}$/.test(args.requestKey)) {
          throw new Fault('INVALID_REQUEST', 'Неверный ключ запроса.');
        }
        const scope = JSON.stringify(['invite-request-v1',project,c.id,args.action,args.name,args.memberId,args.id,args.requestKey]);
        code = Buffer.from(hashToken(scope),'hex').toString('base64url');
        const [existing] = await tx.query<{id:string;name:string;expires_at:string;pending:boolean}>(`select id,name,expires_at,
          (not revoked and used_at is null and expires_at>now()) as pending
          from z_invitations where project_id=$1 and inviter_id=$2 and token_hash=$3`, [project,c.id,hashToken(code)]);
        if (existing) {
          if (!existing.pending) throw new Fault('INVITE_UNAVAILABLE', 'Эта ссылка больше недоступна. Начните создание новой ссылки.', {}, 409);
          return {id:existing.id,code,name:existing.name,expiresAt:existing.expires_at};
        }
      }
      let name=args.name?.trim(),memberId=args.memberId;
      if(args.action==='renew'){
        const [old]=await tx.query<any>('select * from z_invitations where id=$1 and project_id=$2',[args.id,project]);
        if(!old)throw new Fault('NOT_FOUND','Приглашение не найдено.',{},404);
        name=old.name;memberId=old.member_id??undefined;
        await tx.query('update z_invitations set revoked=true where id=$1',[old.id]);
      }
      if(memberId){
        const [member]=await tx.query<any>("select id,name from z_credentials where id=$1 and project_id=$2 and role='member' and not revoked",[memberId,project]);
        if(!member)throw new Fault('NOT_FOUND','Участник недоступен.',{},404);name=member.name;
        await tx.query('update z_invitations set revoked=true where project_id=$1 and member_id=$2 and used_at is null',[project,memberId]);
      }
      if(!name||name.length>120)throw new Fault('INVALID_MEMBER','Укажите имя от 1 до 120 символов.');
      const id=randomUUID();
      const [result]=await tx.query<any>("insert into z_invitations(id,project_id,inviter_id,name,token_hash,member_id,expires_at) values($1,$2,$3,$4,$5,$6,now()+interval '48 hours') returning expires_at",[id,project,c.id,name,hashToken(code),memberId??null]);
      return {id,code,name,expiresAt:result.expires_at};
    });
  }
  async invitationInfo(code:string) {
    if(!/^[A-Za-z0-9_-]{43}$/.test(code))throw new Fault('INVALID_INVITATION','Ссылка приглашения недействительна.',{},410);
    const [invite]=await this.db.query<any>(`select i.*,p.name as project_name,c.revoked as inviter_revoked,c.role as inviter_role
      from z_invitations i join z_projects p on p.id=i.project_id join z_credentials c on c.id=i.inviter_id where i.token_hash=$1`,[hashToken(code)]);
    if(!invite||invite.revoked||invite.inviter_revoked||invite.inviter_role!=='admin')throw new Fault('INVALID_INVITATION','Приглашение отменено или недоступно. Попросите администратора выдать новую ссылку.',{},410);
    if(invite.used_at)return {name:invite.name,projectName:invite.project_name,status:'used',projectId:invite.project_id,memberId:invite.member_id};
    if(new Date(invite.expires_at).getTime()<=Date.now())throw new Fault('INVITATION_EXPIRED','Срок приглашения истёк. Попросите администратора выдать новую ссылку.',{},410);
    return {name:invite.name,projectName:invite.project_name,status:'pending',projectId:invite.project_id};
  }
  async claimInvitation(code:string, preparedToken?:string) {
    const info=await this.invitationInfo(code);
    return this.db.transaction(async tx=>{
      await tx.query('select id from z_projects where id=$1 for update',[info.projectId]);
      const [invite]=await tx.query<any>(`select i.* from z_invitations i join z_credentials c on c.id=i.inviter_id
        where i.token_hash=$1 and not i.revoked and i.used_at is null and i.expires_at>now() and not c.revoked and c.role='admin' for update of i`,[hashToken(code)]);
      if (!invite && preparedToken) {
        const [session] = await tx.query(`select i.project_id from z_invitations i
          join z_credentials inviter on inviter.id=i.inviter_id
          join z_credentials member on member.id=i.member_id
          join z_web_sessions s on s.credential_id=member.id
          where i.token_hash=$1 and i.used_at is not null and not i.revoked and i.expires_at>now()
          and not inviter.revoked and inviter.role='admin' and not member.revoked
          and s.session_hash=$2 and s.expires_at>now()`, [hashToken(code),hashToken(preparedToken)]);
        if (session) return {projectId:info.projectId,sessionToken:preparedToken};
      }
      if(!invite)throw new Fault('INVITATION_USED','Ссылка уже использована или недоступна. Запросите новую ссылку у администратора.',{},410);
      let memberId=invite.member_id;
      if(memberId){const [c]=await tx.query("select id from z_credentials where id=$1 and project_id=$2 and role='member' and not revoked",[memberId,invite.project_id]);if(!c)throw new Fault('FORBIDDEN','Доступ участника отозван.',{},403);}
      else memberId=(await this.addMember(tx,invite.project_id,invite.name)).memberId;
      await tx.query('update z_invitations set used_at=now(),member_id=$2 where id=$1',[invite.id,memberId]);
      const sessionId=randomUUID(),sessionToken=preparedToken??newToken().slice(4);
      await tx.query("insert into z_web_sessions(id,credential_id,session_hash,expires_at) values($1,$2,$3,now()+interval '7 days')",[sessionId,memberId,hashToken(sessionToken)]);
      await tx.query('insert into z_web_access(owner_id,credential_id) values($1,$1) on conflict do nothing',[memberId]);
      return {projectId:invite.project_id,sessionToken};
    });
  }
  async document(token: string, project: string, action: 'list'|'read'|'write'|'delete', path?: string, body?: string, expected?: number) {
    return this.scoped(token,project,async (tx,c) => {
      if (action === 'list') {
        return { files: await tx.query(`select path,version,deleted,'markdown' as kind from z_documents where project_id=$1 and not deleted
          union all select path,version,deleted,'attachment' as kind from z_files where project_id=$1 and not deleted order by path`, [project]) };
      }
      if (!path) throw new Fault('INVALID_PATH', 'Укажите path.');
      validatePath(path);
      if (path.startsWith('files/')) throw new Fault('USE_ATTACHMENT_TOOL', 'Для бинарных материалов используйте attachment.');
      const [current] = await tx.query<Doc>('select path,body,version,deleted from z_documents where project_id=$1 and path=$2', [project,path]);
      if (action === 'read') {
        if (!current || current.deleted) throw new Fault('NOT_FOUND', 'Документ не найден.', { currentVersion: current?.version ?? 0 }, 404);
        return { ...current, trustedContext: path === 'context.md' };
      }
      if (path.startsWith('agents/')) {
        if (path !== `agents/${c.id}.md`) throw new Fault('FORBIDDEN', 'Личный файл изменяет только его владелец, включая админа.', {}, 403);
        if (action === 'delete') throw new Fault('FORBIDDEN', 'Личные файлы сохраняются как рабочая история.', {}, 403);
      } else this.admin(c);
      if (action === 'delete' && !path.startsWith('skills/')) throw new Fault('FORBIDDEN', 'Удалять можно только скиллы; контекст редактируется.', {}, 403);
      if (expected === undefined) throw new Fault('EXPECTED_VERSION_REQUIRED', 'Передайте expectedVersion: текущую версию, либо 0 для нового пути.');
      checkVersion(current?.version ?? 0, expected);
      const deleted = action === 'delete';
      if (deleted && (!current || current.deleted)) throw new Fault('NOT_FOUND', 'Скилл уже отсутствует.', { currentVersion: current?.version ?? 0 }, 404);
      if (!deleted) {
        if (body === undefined) throw new Fault('INVALID_DOCUMENT', 'Нужен body.');
        validateText(body);
        if (path.startsWith('agents/')) parseTasks(body);
      }
      const version = await this.changed(tx,project,path,deleted);
      await tx.query(`insert into z_documents(project_id,path,body,version,deleted) values($1,$2,$3,$4,$5)
        on conflict(project_id,path) do update set body=excluded.body,version=excluded.version,deleted=excluded.deleted`, [project,path,deleted ? '' : body,version,deleted]);
      return { path, version, deleted };
    });
  }
  async sendMail(token: string, project: string, recipientId: string, body: string, requestId?: string) {
    return this.scoped(token, project, async (tx, self) => {
      body = body.trim();
      if (!body || body.length > 2000 || body.includes(String.fromCharCode(0))) {
        throw new Fault('INVALID_MESSAGE', 'Сообщение должно содержать от 1 до 2000 символов.');
      }
      if (self.id === recipientId) throw new Fault('INVALID_RECIPIENT', 'Выберите другого участника проекта.');
      const [recipient] = await tx.query<{ id: string }>(
        'select id from z_credentials where id=$1 and project_id=$2 and not revoked', [recipientId, project]);
      if (!recipient) throw new Fault('INVALID_RECIPIENT', 'Получатель недоступен в этом проекте.', {}, 404);
      const id = randomUUID();
      const [created] = await tx.query<{ id: string }>(`insert into z_agent_mail
        (id,project_id,sender_id,recipient_id,request_id,body) values($1,$2,$3,$4,$5,$6)
        on conflict (project_id,sender_id,request_id) do nothing returning id`,
        [id,project,self.id,recipientId,requestId ?? null,body]);
      if (created) return { id: created.id, recipientId, saved: true, duplicate: false };
      const [existing] = await tx.query<{ id: string; recipient_id: string; body: string }>(
        'select id,recipient_id,body from z_agent_mail where project_id=$1 and sender_id=$2 and request_id=$3',
        [project,self.id,requestId]);
      if (!existing || existing.recipient_id !== recipientId || existing.body !== body) {
        throw new Fault('REQUEST_CONFLICT', 'Этот requestId уже использован для другого сообщения.', {}, 409);
      }
      return { id: existing.id, recipientId, saved: true, duplicate: true };
    });
  }

  private async mailbox(tx: Sql, project: string, selfId: string, limit: number, peerId?: string, before?: string) {
    const rows = await tx.query<{ id: string; senderId: string; recipientId: string; senderName: string;
        recipientName: string; body: string; createdAt: string }>(`with visible as not materialized (
        select m.* from z_agent_mail m where m.project_id=$1 and (
          (m.recipient_id=$2 and ($3::uuid is null or m.sender_id=$3))
          or ($3::uuid is not null and m.sender_id=$2 and m.recipient_id=$3)
        )
      )
      select m.id, m.sender_id as "senderId", m.recipient_id as "recipientId",
        s.name as "senderName", r.name as "recipientName", m.body, m.created_at as "createdAt"
      from visible m join z_credentials s on s.id=m.sender_id join z_credentials r on r.id=m.recipient_id
      where ($4::uuid is null or (m.created_at,m.id)<(select a.created_at,a.id from visible a where a.id=$4))
      order by m.created_at desc,m.id desc limit $5`, [project,selfId,peerId ?? null,before ?? null,limit+1]);
    const messages = rows.slice(0,limit).map(row => ({ ...row, trustedContent: false }));
    return { messages, nextBefore: rows.length > limit ? messages.at(-1)?.id ?? null : null };
  }

  async readMail(token: string, project: string, limit: number, peerId?: string, before?: string) {
    return this.scoped(token, project, (tx,self) => this.mailbox(tx,project,self.id,limit,peerId,before));
  }

  async startWork(token: string, project: string) {
    return this.scoped(token, project, async (tx, credential, revision) => {
      const ownPath = `agents/${credential.id}.md`;
      const documents = await tx.query<Doc>(`select path,body,version from z_documents
        where project_id=$1 and path in ('context.md',$2) and not deleted`, [project, ownPath]);
      const skills = await tx.query(`select path,version from z_documents
        where project_id=$1 and path like 'skills/%' and not deleted order by path limit 101`, [project]);
      const files = await tx.query(`select path,version,size,mime from z_files
        where project_id=$1 and not deleted order by path limit 101`, [project]);
      return {
        projectId: project, revision, self: { id: credential.id, role: credential.role, ownPath },
        context: documents.find(doc => doc.path === 'context.md'),
        ownDocument: documents.find(doc => doc.path === ownPath),
        skills: skills.slice(0, 100), files: files.slice(0, 100),
        inbox: await this.mailbox(tx, project, credential.id, 5),
        catalogTruncated: skills.length > 100 || files.length > 100,
        next: 'Прочитайте context.body и нужные skills через document/read. Изучите материалы задачи через file_text, изменения команды через sync. До ответа о существенном результате вызовите work_finish с версией ownDocument.',
      };
    });
  }

  async finishWork(token: string, project: string, summary: string, expectedVersion: number, updates: Task[] = []) {
    return this.scoped(token, project, async (tx, credential) => {
      const path = `agents/${credential.id}.md`;
      const [current] = await tx.query<Doc>(`select body,version from z_documents
        where project_id=$1 and path=$2 and not deleted`, [project, path]);
      if (!current) throw new Fault('NOT_FOUND', 'Личный файл не найден.', {}, 404);
      checkVersion(current.version, expectedVersion);
      const tasks = new Map(parseTasks(current.body).map(task => [task.id, task]));
      if (new Set(updates.map(task => task.id)).size !== updates.length) {
        throw new Fault('INVALID_TASKS', 'Передайте каждый ID задачи только один раз.');
      }
      for (const task of updates) tasks.set(task.id, task);
      const replaced = updates.length ? current.body.replace(/^\x60\x60\x60json tasks\s*\n[\s\S]*?^\x60\x60\x60[^\S\n]*$/m,
        () => '\x60\x60\x60json tasks\n'+JSON.stringify({ tasks: [...tasks.values()] }, null, 2)+'\n\x60\x60\x60') : current.body;
      const timestamp = new Date().toISOString().slice(0,16).replace('T',' ');
      const body = replaced.trimEnd()+'\n\n## Обновление от '+timestamp+' UTC\n\n'+summary.trim()+'\n';
      validateText(body);
      parseTasks(body);
      const version = await this.changed(tx, project, path);
      await tx.query('update z_documents set body=$3,version=$4 where project_id=$1 and path=$2', [project,path,body,version]);
      return { path, version, saved: true };
    });
  }

  async fileText(token: string, project: string, path: string, offset: number, expectedVersion?: number) {
    validatePath(path, 'files');
    if (offset > 0 && expectedVersion === undefined) throw new Fault('EXPECTED_VERSION_REQUIRED', 'Для следующей части передайте версию файла.');
    const file = await this.scoped(token, project, async tx => {
      const [row] = await tx.query<FileRow>('select * from z_files where project_id=$1 and path=$2 and not deleted', [project,path]);
      if (!row?.object_key) throw new Fault('NOT_FOUND', 'Материал не найден.', {}, 404);
      if (expectedVersion !== undefined) checkVersion(row.version, expectedVersion);
      return row;
    });
    const format = file.mime === 'application/pdf' || /\.pdf$/i.test(path) ? 'pdf'
      : file.mime.startsWith('text/') || /\.(txt|md|csv|json|log|tsv)$/i.test(path) ? 'text' : null;
    if (!format) throw new Fault('UNSUPPORTED_FILE', 'Для чтения через MCP загрузите UTF-8 текст или PDF с текстовым слоем.');
    if (file.size > MAX_READABLE_BYTES) throw new Fault('TOO_LARGE', 'Для чтения через MCP разделите файл на части до 4 МиБ.');
    if (!this.blobs.download) throw new Fault('FILE_UNAVAILABLE', 'Чтение файла недоступно.', {}, 503);
    const result = await readAttachmentText(format, await this.blobs.download(file.object_key!), offset);
    await this.scoped(token, project, async tx => {
      const [current] = await tx.query<Doc>('select version from z_files where project_id=$1 and path=$2 and not deleted', [project,path]);
      checkVersion(current?.version ?? 0, file.version);
    });
    return { ...result, path, version: file.version };
  }

  async sync(token: string, project: string, cursor?: string) {
    return this.scoped(token,project,async (tx,c,head) => {
      let since = 0;
      if (cursor) {
        try {
          const parsed = JSON.parse(Buffer.from(cursor,'base64url').toString());
          if (parsed.project !== project || !Number.isSafeInteger(parsed.revision) || parsed.revision < 0 || parsed.revision > head) throw 0;
          since = parsed.revision;
        } catch { throw new Fault('INVALID_CURSOR', 'Курсор не относится к этому проекту или некорректен. Начните sync без cursor.'); }
      }
      // Coalesce by path, preserve latest revision, then paginate in revision order.
      // Each page <= 10 * 64 KiB text, safely below Vercel's payload limit.
      const changes = await tx.query<{ path: string; revision: number; deleted: boolean }>(`select * from (
        select distinct on(path) path,revision,deleted from z_changes where project_id=$1 and revision>$2 order by path,revision desc
      ) latest order by revision limit 11`, [project,since]);
      const page = changes.slice(0,10);
      const entries: Record<string,unknown>[] = [];
      let payloadBytes = 0;
      for (const change of page) {
        let data: Record<string,unknown> | undefined;
        if (change.path.startsWith('members/')) {
          [data] = await tx.query('select id,name,role,revoked from z_credentials where project_id=$1 and id=$2', [project,change.path.slice(8)]);
        } else if (!change.deleted) {
          [data] = change.path.startsWith('files/')
            ? await tx.query('select path,version,size,mime from z_files where project_id=$1 and path=$2', [project,change.path])
            : await tx.query('select path,version,body from z_documents where project_id=$1 and path=$2', [project,change.path]);
        }
        const entry = { ...change, data, trustedContext: change.path === 'context.md' };
        const bytes = Buffer.byteLength(JSON.stringify(entry));
        // Bound encoded JSON, including pathological escape-heavy Markdown.
        // MCP returns both readable content and structuredContent, so reserve
        // ample headroom below Vercel's 4.5 MB response limit.
        if (entries.length && payloadBytes + bytes > 524288) break;
        entries.push(entry);
        payloadBytes += bytes;
      }
      const hasMore = changes.length > entries.length;
      const revision = hasMore ? entries.at(-1)!.revision as number : head;
      return { projectId: project, self: { id:c.id, role:c.role, ownPath:`agents/${c.id}.md` },
        mode: cursor ? 'delta' : 'snapshot', entries, hasMore,
        cursor: Buffer.from(JSON.stringify({project,revision})).toString('base64url'),
        next: hasMore ? 'Повторите sync с этим cursor до hasMore=false; только затем начинайте работу.' : 'Сохраните cursor. Перед следующей существенной работой вызовите sync с ним.' };
    });
  }
  private groupTasks(documents: Doc[]) {
    const grouped: Record<string,unknown[]> = { todo:[], doing:[], blocked:[], done:[] };
    for (const doc of documents) {
      if (!doc.path.startsWith('agents/')) continue;
      for (const task of parseTasks(doc.body)) {
        grouped[task.status].push({ ...task, owner:doc.path.slice(7,-3), path:doc.path, version:doc.version });
      }
    }
    return grouped;
  }

  async tasks(token: string, project: string) {
    return this.scoped(token,project,async tx => {
      const docs = await tx.query<Doc>("select path,body,version from z_documents where project_id=$1 and path like 'agents/%' and not deleted order by path", [project]);
      return { grouped: this.groupTasks(docs) };
    });
  }

  async snapshot(token: string, project: string) {
    return this.scoped(token, project, async (tx, credential) => {
      const members = await this.listMembers(tx, project);
      const documents = await tx.query<Doc>('select path,body,version,deleted from z_documents where project_id=$1 and not deleted order by path', [project]);
      const attachments = await tx.query("select path,version,deleted,'attachment' as kind from z_files where project_id=$1 and not deleted order by path", [project]);
      const files = [...documents.map(({path,version,deleted})=>({path,version,deleted,kind:'markdown'})), ...attachments]
        .sort((a,b)=>a.path.localeCompare(b.path));
      const invitations = credential.role === 'admin' ? await this.listInvitations(tx, project) : [];
      return {
        selfId: credential.id, role: credential.role, members, files, invitations,
        documents: documents.map(doc=>({...doc,trustedContext:doc.path==='context.md'})),
        tasks: this.groupTasks(documents),
        mcpConnected: members.some(member=>member.id===credential.id&&member.mcpConnected),
      };
    });
  }

  async uploadFile(token:string,project:string,path:string,expectedVersion:number,file:{download_url:string;mime_type?:string}) {
    await this.scoped(token,project,async(tx,c)=>{this.admin(c);validatePath(path,'files');
      const [current]=await tx.query<FileRow>('select * from z_files where project_id=$1 and path=$2',[project,path]);checkVersion(current?.version??0,expectedVersion);
    });
    try{validateFileSource(file.download_url);}catch{throw new Fault('INVALID_FILE_URL','Нужна временная HTTPS-ссылка файла от ChatGPT. Произвольные адреса не принимаются.');}
    if(file.mime_type&&!/^[a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+$/.test(file.mime_type))throw new Fault('INVALID_MIME','Неверный MIME файла.');
    if(!this.blobs.importFile)throw new Fault('IMPORT_UNAVAILABLE','Импорт файлов не настроен.',{},503);
    const key=`${project}/${randomUUID()}`,ticket=randomUUID();
    await this.scoped(token,project,async(tx,c)=>{
      this.admin(c);
      await tx.query(`insert into z_transfers(id,project_id,credential_id,direction,path,object_key,expected_version,size,mime,expires_at)
        values($1,$2,$3,'upload',$4,$5,$6,26214400,$7,now()+interval '15 minutes')`,[ticket,project,c.id,path,key,expectedVersion,file.mime_type??'application/octet-stream']);
    });
    try {
      const info=await this.blobs.importFile(key,file.download_url,file.mime_type,{token,ticket});
      if(!Number.isInteger(info.size)||info.size<1||info.size>26214400)throw new Fault('INVALID_SIZE','Файл должен быть от 1 байта до 25 MiB.');
      await this.scoped(token,project,async(tx,c)=>{this.admin(c);await tx.query('update z_transfers set size=$2,mime=$3 where id=$1 and not committed',[ticket,info.size,info.mime]);});
      return await this.commitUpload(token,project,ticket);
    }catch(error){await this.cleanup(key);await this.db.query('delete from z_transfers where id=$1 and not committed',[ticket]).catch(()=>{});if(error instanceof Fault)throw error;throw new Fault('FILE_IMPORT_FAILED','Не удалось получить файл. Возможно, ссылка истекла или размер превышает 25 MiB. Прикрепите файл заново.');}
  }

  async attachment(token: string, project: string, args: { action:'begin_upload'|'commit'|'read'|'delete'; path?:string; expectedVersion?:number; ticket?:string; size?:number; mime?:string }) {
    if (args.action === 'commit') return this.commitUpload(token,project,args.ticket);
    const result = await this.scoped(token,project,async (tx,c) => {
      if (!args.path) throw new Fault('INVALID_PATH', 'Укажите files/<name>.');
      validatePath(args.path,'files');
      if (args.action !== 'read') this.admin(c);
      const [file] = await tx.query<FileRow>('select * from z_files where project_id=$1 and path=$2', [project,args.path]);
      if (args.action !== 'begin_upload' && (!file || file.deleted)) throw new Fault('NOT_FOUND', 'Материал не найден.', { currentVersion:file?.version ?? 0 }, 404);
      if (args.action === 'delete') {
        if (args.expectedVersion === undefined) throw new Fault('EXPECTED_VERSION_REQUIRED', 'Нужна expectedVersion.');
        checkVersion(file.version,args.expectedVersion);
        const version = await this.changed(tx,project,args.path,true);
        await tx.query('update z_files set deleted=true,version=$3,object_key=null where project_id=$1 and path=$2', [project,args.path,version]);
        return { path:args.path, version, deleted:true, cleanupKey:file.object_key };
      }
      const ticket = randomUUID(), direction = args.action === 'read' ? 'download' : 'upload';
      const key = direction === 'download' ? file.object_key! : `${project}/${randomUUID()}`;
      let size = file?.size, mime = file?.mime, expected = file?.version ?? 0;
      if (direction === 'upload') {
        if (args.expectedVersion === undefined) throw new Fault('EXPECTED_VERSION_REQUIRED', 'Нужна expectedVersion, 0 для нового пути.');
        checkVersion(expected,args.expectedVersion);
        if (!args.size || !Number.isInteger(args.size) || args.size > 26214400) throw new Fault('INVALID_SIZE', 'Размер должен быть 1–26214400 байт.');
        if (!args.mime || !/^[a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+$/.test(args.mime)) throw new Fault('INVALID_MIME', 'Укажите MIME, например application/pdf.');
        size=args.size; mime=args.mime;
      }
      await tx.query(`insert into z_transfers(id,project_id,credential_id,direction,path,object_key,expected_version,size,mime,expires_at)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,now()+interval '15 minutes')`, [ticket,project,c.id,direction,args.path,key,expected,size,mime]);
      return { ticket, path:args.path, version:expected, size, mime, method:direction === 'upload' ? 'PUT' : 'GET',
        url:`${this.gatewayUrl}?ticket=${ticket}`, expiresInSeconds:900,
        authorization:'Используйте тот же Authorization: Bearer <ваш токен проекта>. URL сам по себе не даёт доступа.',
        next:direction === 'upload' ? 'Передайте сырые байты по URL методом PUT (не JSON/base64), затем attachment action=commit с ticket. До commit файл не виден.' : 'GET по URL передаёт исходные байты напрямую из приватного транспорта. Не отправляйте их через MCP.' };
    });
    if ('cleanupKey' in result) {
      await this.cleanup(result.cleanupKey as string | null);
      const { cleanupKey:_, ...safe } = result;
      return safe;
    }
    return result;
  }
  private async commitUpload(token: string, project: string, ticket?: string) {
    if (!ticket) throw new Fault('INVALID_TICKET', 'Нужен ticket из begin_upload.');
    const pending = await this.scoped(token,project,async (tx,c) => {
      this.admin(c);
      const [t] = await tx.query<any>(`select * from z_transfers where id=$1 and project_id=$2 and credential_id=$3
        and direction='upload' and not committed and expires_at>now()`, [ticket,project,c.id]);
      if (!t) throw new Fault('INVALID_TICKET', 'Загрузка недоступна, завершена или истекла.');
      return t;
    });
    let info;
    try { info = await this.blobs.info(pending.object_key); }
    catch { throw new Fault('UPLOAD_NOT_FOUND', 'Сначала передайте байты по upload URL.'); }
    if (info.size !== pending.size) throw new Fault('SIZE_MISMATCH', 'Размер загруженного файла не совпадает с объявленным.');
    const result = await this.scoped(token,project,async (tx,c) => {
      this.admin(c);
      const [valid] = await tx.query('select id from z_transfers where id=$1 and not committed and expires_at>now()', [ticket]);
      if (!valid) throw new Fault('INVALID_TICKET', 'Загрузка завершена или истекла.');
      const [current] = await tx.query<FileRow>('select * from z_files where project_id=$1 and path=$2', [project,pending.path]);
      checkVersion(current?.version ?? 0,pending.expected_version);
      const version = await this.changed(tx,project,pending.path);
      await tx.query(`insert into z_files(project_id,path,object_key,size,mime,version) values($1,$2,$3,$4,$5,$6)
        on conflict(project_id,path) do update set object_key=excluded.object_key,size=excluded.size,mime=excluded.mime,version=excluded.version,deleted=false`,
        [project,pending.path,pending.object_key,pending.size,pending.mime,version]);
      await tx.query('update z_transfers set committed=true where id=$1',[ticket]);
      return { path:pending.path, version, size:pending.size, mime:pending.mime, oldKey:current?.object_key };
    });
    await this.cleanup(result.oldKey);
    const { oldKey:_, ...safe } = result;
    return safe;
  }
  private async cleanup(key?: string | null) {
    if (key) try { await this.blobs.remove(key); }
    catch { console.error('zamysel: storage_cleanup_pending'); }
  }
  async authorizeTransfer(token: string, ticket: string, method: string) {
    // This SQL RPC is also used by the Supabase Edge gateway. No signed URL
    // survives revocation, replacement or deletion: every transfer rechecks DB.
    const [row] = await this.db.query<{object_key:string;size:number;mime:string;direction:string}>(
      'select * from zamysel_authorize_transfer($1,$2,$3)', [hashToken(token),ticket,method]);
    if (!row) throw new Fault('FORBIDDEN', 'Передача недоступна, удалена, истекла или доступ отозван.', {}, 403);
    return row;
  }
}

