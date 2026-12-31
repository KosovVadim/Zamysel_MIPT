import {mostCatalog} from './project-tools.ts';
import { mostJobs } from './most-jobs.ts';
import { automate, mostDraft, draftGuide, draftRules } from './most-draft.ts';
import {activate,device,pairedUser,issueLink,snapshot,webCredentials} from './most-device.ts';
import {delta,most,mostLink,negotiate,stream,waitForEvent} from './most.ts';
import { deadlineEvents } from './deadline-events.ts';
import { inviteImage, inviteMeta } from './invite-card.ts';
// Сборка приложения и HTTP-адаптер. Маршруты и проверка входа берутся из contract.ts.
import { createMcpHandler } from '@modelcontextprotocol/server';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Access, sha, type Ctx } from './access.ts';
import { endpoints, Fault, LIMITS, notFound, type Endpoint, type EndpointKey } from './contract.ts';
import type { Database } from './db.ts';
import type { Embedder } from './embeddings.ts';
import { Files } from './files.ts';
import { chat, infobotConfig } from './infobot.ts';
import { Graph } from './graph.ts';
import { jiraFleet } from './jira.ts';
import { projectRuns } from './runs.ts';
import { createMcp } from './mcp.ts';
import { nodeList, queue, nodeContext, heartbeat, nodeStatus } from './nodes.ts';
import { OAuth } from './oauth.ts';
import { Search } from './search.ts';
import { SocialSignIn, socialProviders, type SocialSignInConfig } from './social-sign-in.ts';

export type App = Awaited<ReturnType<typeof createApp>>;
type Call = { ctx: Ctx; ip: string; p: Record<string, string>; q: any; b: any; traceId: string; session?: string; setCookie(token: string | null): void };
const MIME: Record<string, string> = { '.webmanifest':'application/manifest+json', '.png':'image/png', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8' };
const SECURITY = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; manifest-src 'self'; worker-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" };

export async function createApp(o: { db: Database; publicUrl: string; secret: string; filesDir: string; embedder: Embedder | null; proxied?: boolean; searchOff?: string; log?: (e: Record<string, unknown>) => void; socialSignIn?: SocialSignInConfig; eventSender?: Parameters<typeof deadlineEvents>[2]; providerFetch?: typeof globalThis.fetch }) {
  const origin = new URL(o.publicUrl).origin, secure = origin.startsWith('https:'), log = o.log ?? (() => {});
  const cookieName = secure ? '__Host-zamysel_session' : 'zamysel_session';
  const socialCookie = secure ? '__Host-zamysel_social' : 'zamysel_social';
  const cookieValue = (name: string, value: string | null, maxAge: number, sameSite: 'Strict' | 'Lax') =>
    `${name}=${value ?? ''}; HttpOnly; SameSite=${sameSite}; Path=/; Max-Age=${value ? maxAge : 0}${secure ? '; Secure' : ''}`;
  const sessionCookie = (value: string | null) => cookieValue(cookieName, value, LIMITS.sessionDays * 86_400, 'Strict');
  const bot = infobotConfig();
  const access = new Access(o.db, origin, o.secret), graph = new Graph(o.db, bot), search = new Search(o.db, o.embedder), oauth = new OAuth(o.db, access, origin);
  const jobs=mostJobs(graph,async(project,userId,call,trace):Promise<object>=>{
    // The GET catalog excludes all admin and write variants, even for owners.
    return mostCatalog(app,{userId,channel:'web'},
      {channel:'most',scope:project,owner:false,expanded:false,method:'GET'},
      {action:'invoke',...call},trace);
  });
  const runs = projectRuns(graph);
  const jira = jiraFleet(graph, origin);
  const events = deadlineEvents(o.db,o.secret,o.eventSender);
  const social = new SocialSignIn(o.db, access, origin, o.socialSignIn ?? {}, o.providerFetch);
  const files = new Files({ db: o.db, graph, dir: o.filesDir, origin, embedder: o.embedder });
  graph.onWrite = () => files.kick();
  files.log = log;
  const createProject = async (ctx: Ctx, input: Parameters<Access['createProject']>[1]) => {
    const p = await access.createProject(ctx, input);
    await graph.installSkills(ctx, p.id); files.kick();
    return p;
  };

  async function reportNode(ctx:Ctx, projectId:string, nodeId:string, signal:Parameters<typeof heartbeat>[4]) {
    rate('heartbeat:' + ctx.userId, 120, 60);
    const result = await heartbeat(o.db,ctx,projectId,nodeId,signal);
    if (result.active && signal.kind==='worker' && signal.state==='idle' && nodeId!==bot.nodeId)
      await runs.reconcile(ctx,projectId,nodeId);
    return result;
  }
  const handlers: Record<EndpointKey, (c: Call) => Promise<unknown>> = {
    'GET /auth/providers': async () => ({ providers: social.enabled() }),
    'POST /auth/signup': async ({ b, ip, setCookie }) => {
      rate(`signup:${ip}`, 10, 600);
      const user = await access.createUser(b);
      setCookie(await access.openSession(user.id));
      return { user };
    },
    'POST /auth/register': async ({ b, setCookie }) => { const user = await access.register(b); setCookie(await access.openSession(user.id)); return { user }; },
    'POST /auth/login': async ({ b, ip, setCookie }) => { rate(`login:${b.login}:${ip}`, 10, 300); const user = await access.login(b.login, b.password); setCookie(await access.openSession(user.id)); return { user }; },
    'POST /auth/logout': async ({ session, setCookie }) => { await access.closeSession(session); setCookie(null); return { ok: true }; },
    'GET /me': c => access.me(c.ctx.userId),
    'DELETE /me/connections/{id}': c => access.disconnect(c.ctx.userId, c.p.id),
    'PUT /projects/{projectId}/appearance': c => access.updateProject(c.ctx,c.p.projectId,c.b),
    'POST /projects/{projectId}/seen': c => access.seen(c.ctx,c.p.projectId,c.b.seq),
    'POST /projects/{projectId}/revoke-shared': c => access.revokeShared(c.ctx,c.p.projectId),
    'GET /projects': c => access.listProjects(c.ctx.userId, c.q.cursor, c.q.limit),
    'POST /projects': c => createProject(c.ctx, c.b),
    'GET /projects/{projectId}/manifest': c => graph.manifest(c.ctx, c.p.projectId),
    'GET /projects/{projectId}/graph': c => graph.map(c.ctx, c.p.projectId),
    'GET /projects/{projectId}/schema/{type}': c => graph.schema(c.ctx, c.p.projectId, c.p.type),
    'PUT /projects/{projectId}/schema/{type}': c => graph.extendSchema(c.ctx, c.p.projectId, c.p.type, c.b),
    'PUT /projects/{projectId}/trusted-sources': c => access.setTrustedSources(c.ctx, c.p.projectId, c.b.sources),
    'GET /projects/{projectId}/members': c => access.members(c.ctx, c.p.projectId),
    'DELETE /projects/{projectId}/members/{id}': c => access.removeMember(c.ctx, c.p.projectId, c.p.id),
    'POST /projects/{projectId}/invites': c => access.invite(c.ctx, c.p.projectId, c.b.requestId, c.b.shared),
    'DELETE /projects/{projectId}/invites/{id}': c => access.revokeInvite(c.ctx, c.p.projectId, c.p.id),
    'POST /invites/preview': c => access.previewInvite(c.b.token),
    'POST /invites/accept': c => access.acceptInvite(c.ctx, c.b.token),
    'POST /query': c => c.b.mode === 'search' ? search.search(c.ctx, c.b) : graph.list(c.ctx, c.b),
    'GET /projects/{projectId}/nodes': c => nodeList(o.db, c.ctx, c.p.projectId, c.q),
    'GET /projects/{projectId}/jira': c => jira.dashboard(c.ctx,c.p.projectId,c.q.job),
    'POST /projects/{projectId}/jira': c => jira.act(c.ctx,c.p.projectId,c.b),
    'POST /projects/{projectId}/runs': c => runs.start(c.ctx,c.p.projectId,c.b),
    'GET /projects/{projectId}/runs': c => runs.list(c.ctx,c.p.projectId,c.q),
    'GET /projects/{projectId}/runs/{id}': c => runs.get(c.ctx,c.p.projectId,c.p.id),
    'POST /projects/{projectId}/runs/{id}/control': c => runs.control(c.ctx,c.p.projectId,c.p.id,c.b),
    'GET /projects/{projectId}/nodes/{id}/status': c => nodeStatus(o.db, c.ctx, c.p.projectId, c.p.id),
    'POST /projects/{projectId}/nodes/{id}/heartbeat': c => reportNode(c.ctx,c.p.projectId,c.p.id,c.b),
    'GET /projects/{projectId}/queue': c => queue(o.db, c.ctx, c.p.projectId, c.q),
    'GET /projects/{projectId}/nodes/{id}/context': c => nodeContext(o.db, c.ctx, c.p.projectId, c.p.id, c.q),
    'GET /projects/{projectId}/objects/{id}': c => graph.get(c.ctx, c.p.projectId, c.p.id),
    'POST /projects/{projectId}/mutations': c => graph.mutate(c.ctx, c.p.projectId, c.b.operations, c.traceId),
    'POST /projects/{projectId}/sync': c => graph.sync(c.ctx, c.p.projectId, c.b.cursor, c.b.filters, c.b.limit),
    'GET /projects/{projectId}/activity': c => graph.activity(c.ctx, c.p.projectId, c.q.cursor, c.q.objectId, c.q.limit),
    'POST /projects/{projectId}/files/prepare': c => files.prepare(c.ctx, c.p.projectId, c.b),
    'POST /projects/{projectId}/files/complete': c => files.complete(c.ctx, c.p.projectId, c.b),
    'GET /projects/{projectId}/files/{id}': c => files.read(c.ctx, c.p.projectId, c.p.id, c.q.page, !!c.q.download),
    'POST /projects/{projectId}/files/{id}/retry': c => files.retry(c.ctx, c.p.projectId, c.p.id),
  };
  const routes = (Object.entries(endpoints) as [EndpointKey, Endpoint][]).map(([key, e]) => {
    const [method, path] = key.split(' ');
    return { key, e, method, re: new RegExp(`^${path.replace(/\{(\w+)\}/g, '(?<$1>[^/]+)')}$`) };
  });
  // ponytail: счётчики в памяти одного процесса; при нескольких экземплярах лимит переносится в прокси.
  const windows = new Map<string, { n: number; until: number }>();
  function rate(key: string, max: number, seconds: number) {
    const now = Date.now(), w = windows.get(key);
    if (windows.size > 10_000) for (const [k, v] of windows) if (v.until < now) windows.delete(k);
    if (!w || w.until < now) { windows.set(key, { n: 1, until: now + seconds * 1000 }); return; }
    if (++w.n > max) throw new Fault(429, 'RATE_LIMITED', 'Слишком много запросов. Подождите немного.', { retryAfter: Math.ceil((w.until - now) / 1000) });
  }
  const cookie = (r: Request, name = cookieName) => r.headers.get('cookie')?.split(';').map(c => c.trim()).find(c => c.startsWith(`${name}=`))?.slice(name.length + 1);
  const sameOrigin = (r: Request) => { if (r.headers.get('origin') !== origin) throw new Fault(403, 'INVALID_ORIGIN', `Откройте приложение по адресу ${origin}.`); };

  async function api(request: Request, url: URL, traceId: string, meta: Meta) {
    const path = url.pathname.slice('/api/v1'.length), found = routes.map(r => ({ ...r, m: r.method === request.method ? r.re.exec(path) : null })).find(r => r.m);
    if (!found) throw notFound('Такого метода нет.');
    meta.op = found.key;
    if (request.method !== 'GET') sameOrigin(request);
    const session = cookie(request);
    if (found.e.public) rate(`public:${meta.ip}`, 300, 60);
    const userId = found.e.public ? '' : await access.sessionUser(session);
    if (userId) rate(`user:${userId}`, 600, 60);
    const headers = new Headers({ 'Cache-Control': 'no-store', ...SECURITY });
    const result = await handlers[found.key]({
      ctx: { userId, channel: 'web' }, ip: meta.ip, traceId, session, p: Object.fromEntries(Object.entries(found.m!.groups ?? {}).map(([k, v]) => [k, decodeURIComponent(v)])),
      q: found.e.query ? parse(found.e.query, Object.fromEntries(url.searchParams)) : {}, b: found.e.body ? parse(found.e.body, await json(request)) : {},
      setCookie: token => headers.set('Set-Cookie', sessionCookie(token)),
    });
    const text = JSON.stringify(result);
    meta.bytes = Buffer.byteLength(text);
    headers.set('Content-Type', 'application/json');
    return new Response(text, { headers });
  }
  async function socialRoute(request: Request, url: URL, meta: Meta) {
    const [, name, action] = /^\/auth\/social\/([^/]+)\/(start|callback)$/.exec(url.pathname) ?? [];
    const provider = socialProviders.find(value => value === name);
    if (request.method !== 'GET' || !provider || !social.enabled().includes(provider)) throw notFound();
    meta.op = `social_sign_in.${provider}.${action}`;
    rate(`${meta.op}:${meta.ip}`, 40, 600);
    const headers = new Headers({ 'Cache-Control': 'no-store', ...SECURITY });
    if (action === 'start') {
      const { location, browser } = await social.start(provider, url.searchParams.get('return_to'));
      headers.set('Location', location);
      headers.set('Set-Cookie', cookieValue(socialCookie, browser, 600, 'Lax'));
    } else {
      const { location, token } = await social.finish(provider, url.searchParams, cookie(request, socialCookie));
      headers.set('Location', location);
      if (token) {
        headers.append('Set-Cookie', sessionCookie(token));
        headers.append('Set-Cookie', cookieValue(socialCookie, null, 0, 'Lax'));
      }
    }
    return new Response(null, { status: 303, headers });
  }
  async function oauthRoute(request: Request, url: URL, meta: Meta) {
    meta.op = `${request.method} ${url.pathname}`;
    const cors = { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', ...SECURITY };
    try {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Protocol-Version' } });
      const info = request.method === 'GET' && oauth.metadata(url.pathname);
      if (info) return Response.json(info, { headers: cors });
      if (request.method === 'GET' && url.pathname === '/oauth/authorize') { rate(`authorize:${meta.ip}`, 120, 60); return new Response(null, { status: 303, headers: { Location: await oauth.authorize(url.searchParams), 'Cache-Control': 'no-store' } }); }
      if (request.method === 'GET' && url.pathname === '/oauth/consent') { await access.sessionUser(cookie(request)); return Response.json(await oauth.consentInfo(url.searchParams.get('id') ?? '')); }
      if (request.method === 'POST') {
        const body = await json(request, 16_384);
        if (url.pathname === '/oauth/consent') { sameOrigin(request); return Response.json(await oauth.consent(await access.sessionUser(cookie(request)), String(body.id), body.approve === true)); }
        if (url.pathname === '/oauth/register') { rate(`register:${meta.ip}`, 60, 60); return Response.json(await oauth.register(body), { status: 201, headers: cors }); }
        if (url.pathname === '/oauth/token') return Response.json(await oauth.token(body), { headers: cors });
        if (url.pathname === '/oauth/revoke') return Response.json(await oauth.revoke(body), { headers: cors });
      }
      throw new Fault(404, 'not_found', '');
    } catch (e) {
      if (!(e instanceof Fault)) throw e;
      meta.code = e.code;
      return url.pathname === '/oauth/consent' ? Response.json({ error: { code: e.code, message: e.message, traceId: meta.traceId, details: {} } }, { status: e.status })
        : Response.json({ error: e.code, error_description: e.message }, { status: e.status, headers: cors });
    }
  }
  async function mcp(request: Request, meta: Meta, scope?: string) {
    meta.op = 'mcp';
    if (request.headers.has('origin')) sameOrigin(request);
    const principal = await oauth.authenticate(request.headers.get('authorization'));
    const {userId}=principal;
    rate(`user:${userId}`, 600, 60);
    // ChatGPT's webhook profile includes legacy initialize, unlike the SDK extension.
    const msg = request.method==='POST' ? await json(request.clone()) : null;
    if(typeof msg?.method==='string' && msg.method.startsWith('events/')){
      if(msg.jsonrpc!=='2.0' || !['string','number'].includes(typeof msg.id) ||
        (request.headers.has('mcp-method') && request.headers.get('mcp-method')!==msg.method)) return new Response(null,{status:400});
      meta.op='mcp.'+msg.method;
      if(msg.method==='events/subscribe') rate('event-sub:'+userId,12,60);
      const answer=await events.rpc(principal,msg.method,msg.params);
      if ('result' in answer && answer.result && request.headers.get('mcp-protocol-version')==='2026-07-28') {
        Object.assign(answer.result,{resultType:'complete'});
      }
      return Response.json({jsonrpc:'2.0',id:msg.id,...answer}, {headers:{'Cache-Control':'no-store'}});
    }
    const mostData = scope && msg?.method==='tools/call'
      ? await delta(app,{userId,channel:'mcp'},scope,request.headers.get('most-cursor') || '')
      : undefined;
    const handler = createMcpHandler(() => createMcp(app, { userId, channel: 'mcp' }, (tool, code) => { meta.op = `mcp.${tool}`; meta.code = code; }, scope, mostData), {
      legacy: 'stateless', responseMode: 'auto', maxRequestBodySize: LIMITS.jsonBytes, onerror: e => log({ level: 'warn', op: 'mcp_protocol', traceId: meta.traceId, error: e.message }) });
    const response = await handler.fetch(request);
    if (request.headers.get('mcp-method') === 'subscriptions/listen') return response; // бесконечный поток, SDK закрывает его при отключении клиента
    const body = response.body ? await response.arrayBuffer() : null;
    meta.bytes = body?.byteLength;
    await handler.close();
    const headers = new Headers(response.headers); headers.set('Cache-Control', 'no-store');
    if(body && (msg?.method==='initialize' || msg?.method==='server/discover')){
      const advertise=(raw:string)=>{
        const value=JSON.parse(raw);
        if(value.result?.capabilities) value.result.capabilities.events={};
        return JSON.stringify(value);
      };
      const raw=Buffer.from(body).toString();
      headers.delete('content-length');
      return new Response(headers.get('content-type')?.includes('text/event-stream')
        ? raw.replace(/^data: *({.*})$/gm,(_,line)=>'data: '+advertise(line)) : advertise(raw),{status:response.status,headers});
    }
    return new Response(body, { status: response.status, headers });
  }
  async function transfer(request: Request, url: URL, meta: Meta) {
    meta.op = `${request.method} /files`; // токен из пути в журнал не попадает
    const f = await files.transfer(url.pathname.slice('/files/'.length), request.method, request.body);
    if (!f) return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
    return new Response(f.body, { headers: { ...SECURITY, 'Cache-Control': 'no-store', 'Content-Type': f.mime, 'Content-Length': String(f.size), 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}` } });
  }
  async function ready() {
    const check = async (f: () => Promise<unknown>) => { try { await f(); return true; } catch { return false; } };
    const database = await check(() => o.db.query('select 1 from schema_migrations limit 1')), storage = await check(async () => { const { mkdir, access: can } = await import('node:fs/promises'); await mkdir(o.filesDir, { recursive: true, mode: 0o700 }); await can(o.filesDir, 6); });
    const queue = database ? (await o.db.query(`select count(*) filter (where status <> 'failed')::int as pending, count(*) filter (where status = 'failed')::int as failed from outbox`))[0] : null;
    return Response.json({ database, storage, search: o.embedder ? 'hybrid' : 'words', ...(o.searchOff ? { searchOff: o.searchOff } : {}), queue }, { status: database && storage ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
  }
  const publicDir = join(import.meta.dirname, '..', 'public'), assets = new Set(await readdir(publicDir).catch(() => [] as string[]));

  // Notify only requests for the approved challenge. Timed rechecks cover other replicas.
  const approvals = new Map<string, Set<() => void>>();
  function waitForApproval(hash: string, signal: AbortSignal, ms: number) {
    return new Promise<void>(resolve => {
      const group = approvals.get(hash) ?? new Set<() => void>();
      approvals.set(hash,group);
      const timer = setTimeout(finish,ms);
      function finish() {
        clearTimeout(timer);
        signal.removeEventListener('abort',finish);
        group.delete(finish);
        if (!group.size) approvals.delete(hash);
        resolve();
      }
      group.add(finish);
      signal.addEventListener('abort',finish,{once:true});
      if (signal.aborted) finish();
    });
  }

  async function filePage(ctx:Ctx,id:string,url:URL) {
    const page=Number(url.searchParams.get('page') ?? 1);
    if (!Number.isSafeInteger(page) || page<1) throw new Fault(422,'VALIDATION','Укажите номер страницы от 1.');
    return files.read(ctx,id,url.searchParams.get('id')??'',page,false);
  }

  async function bridge(request: Request, url: URL, meta: Meta) {
    const path = url.pathname,
      id = path.slice('/most/'.length).replace(/\/device$/, '');
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) throw notFound();
    const headers = new Headers({
      ...SECURITY,
      Link: mostLink(path),
      'Cache-Control': 'private, no-store',
      Vary: 'Accept, Cookie, Authorization, Most-Cursor, Most-Project',
    });
    meta.op = 'most';
    if (!['GET', 'HEAD', 'POST'].includes(request.method)) return new Response(null, { status: 405, headers });
    const deviceName = (secure ? '__Host-' : '') + 'most_' + id;
    // A project link can be used without cookies by HTTP clients. Never fall
    // through to the session identity or the wider JSON-RPC endpoint.
    if (request.headers.has('most-project')) {
      if (request.headers.has('origin')) sameOrigin(request);
      const nonce=request.headers.get('most-project')!;
      if (!/^[\w-]{43}$/.test(nonce) || path.endsWith('/device')) throw notFound();
      const {token}=webCredentials(o.secret,id,nonce);
      const identify=async()=>({userId:(await pairedUser(app,id,token)).userId,channel:'web' as const});
      const user=await pairedUser(app,id,token);
      const ctx={userId:user.userId,channel:'web' as const};
      rate('user:'+ctx.userId,600,60);
      const since=request.headers.get('most-cursor') || request.headers.get('last-event-id') || '';
      const action=url.searchParams.get('action') || 'changes';
      meta.op='most.http';
      if (request.method==='HEAD') return new Response(null,{headers});
      if (request.method==='POST') {
        if (!user.automation || !['save','upload','enqueue','cancel'].includes(action)) throw new Fault(403,'PROJECT_SCOPE','Запись без подтверждения не разрешена.');
        rate('most-save:'+ctx.userId,60,60);
        if(action==='enqueue') {
          const job=await jobs.enqueue(user.pairingId,await json(request));
          return Response.json(job,{headers,status:job.state==='queued'?202:200});
        }
        if(action==='cancel') {
          const body=await json(request,1024);
          return Response.json(await jobs.cancel(user.pairingId,String(body.jobId??'')),{headers});
        }
        if(action==='upload') {
          const mime=request.headers.get('content-type')?.split(';')[0]??'';
          const name=decodeURIComponent(request.headers.get('most-filename')??'').trim();
          const key=request.headers.get('idempotency-key')?.trim();
          if(!key||key.length>100||!name||name.length>200||/[\x00-\x1f/\\]/.test(name))
            throw new Fault(422,'VALIDATION','Укажите Most-Filename и Idempotency-Key.');
          const requestId=sha(JSON.stringify(['most-binary',user.pairingId,key]));
          const data=await files.uploadBytes(ctx,id,{name,mime,requestId},await readBytes(request,LIMITS.fileBytes),async tx=>{
            const [live]=await tx.query(
              `select 1 from most_devices d join sessions s on s.token_hash=d.session_hash
               join memberships m on m.id=d.member_id and m.project_id=d.project_id and m.user_id=s.user_id
               where d.project_id=$1 and d.device_hash=$2 and d.automation and d.challenge_hash is null
               and d.activated_at is not null and d.expires_at>now() and s.expires_at>now() and m.removed_at is null for share`,
              [id,sha(token)]);
            if(!live) throw new Fault(403,'PROJECT_SCOPE','Обновите подключение.');
          });
          return Response.json({ok:true,...data},{headers});
        }
        return Response.json(await automate(app,id,ctx.userId,user.pairingId,await json(request)),{headers});
      }
      if (!user.active) await activate(app,token,id);
      if (action==='wait_for_team_event')
        return waitForEvent(app,identify,ctx,id,since,request,headers,Number(url.searchParams.get('timeout')??25));
      if (action==='changes' && request.headers.get('accept')==='text/event-stream')
        return stream(app,identify,ctx,id,since,request,headers);
      if (action==='jobs' && user.automation)
        return Response.json({items:await jobs.recent(user.pairingId)},{headers});
      if (action==='job' && user.automation)
        return Response.json(await jobs.get(user.pairingId,url.searchParams.get('jobId')??''),{headers});
      if (action==='download' && user.automation) {
        const file=await files.read(ctx,id,url.searchParams.get('id')??'',undefined,true);
        return transfer(request,new URL(file.downloadUrl!),meta);
      }
      if (action==='file' && user.automation)
        return Response.json(await filePage(ctx,id,url),{headers});
      if (!['changes','context','get','mine','tasks','notes','history','search','tools','inspect','invoke'].includes(action))
        throw new Fault(403,'PROJECT_SCOPE','Действие недоступно.');
      const raw={...Object.fromEntries(url.searchParams),action};
      headers.set('Most-Write',user.automation?'save':'draft');
      return most(app,ctx,id,raw,since,meta.traceId,request,headers,false,false,async()=>{throw notFound();});
    }
    if (url.searchParams.has('draft') && !path.endsWith('/device')) {
      meta.op = 'most.draft';
      headers.set('X-Robots-Tag','noindex, nofollow, noarchive');
      if (request.method !== 'POST') {
        headers.set('Content-Type','text/html; charset=utf-8');
        return new Response(request.method === 'HEAD' ? null : await readFile(join(publicDir,'most-draft.html')), {headers});
      }
      sameOrigin(request);
      rate('most-draft:'+meta.ip,120,60);
      return Response.json(await mostDraft(app,id,cookie(request),url.searchParams.get('draft')!,
        await json(request),meta.traceId), {headers});
    }
    // Explicit cookie-free, read-only HTML transport for agents with URL fetch only.
    if (!path.endsWith('/device') && (url.searchParams.has('html') || url.searchParams.has('connect') || url.searchParams.has('project') || url.searchParams.has('access') || url.searchParams.has('grant'))) {
      headers.set('Content-Type', 'text/html; charset=utf-8');
      headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
      headers.set('Referrer-Policy','no-referrer');
      const escape = (value: string) => value.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
      const page = (body: string, status = 200) => new Response(request.method === 'HEAD' ? null :
        '<!doctype html><html lang="ru"><meta charset="utf-8"><title>МОСТ</title><main>'+body+'</main></html>', {status,headers});
      if (request.method === 'HEAD') return page('');
      if (request.method !== 'GET') return page('Только чтение.',405);
      // Some web readers discard short HTML. Keep the same authorization and private headers.
      const agentJSON=url.searchParams.get('format')==='json';
      const jsonPage=(data:unknown,status=200)=>{
        headers.set('Content-Type','application/json; charset=utf-8');
        return Response.json(data,{headers,status});
      };
      const codeOnly = url.searchParams.has('connect');
      const readOnly = url.searchParams.has('project');
      const nonce = url.searchParams.get('connect') ?? url.searchParams.get('project') ?? url.searchParams.get('access');
      const mode = nonce !== null ? 'read' : url.searchParams.get('html') ?? 'read';
      meta.op = mode === 'pair' ? 'most.html.pair' : 'most.html.read';
      if (mode === 'pair') {
        rate('pair:' + meta.ip, 15, 300);
        let key = '';
        const response = await device(app,id,undefined,{action:'pair'},new Headers(),value=>{key=value;});
        const data = await response.json() as {code:string};
        const href = origin+path+'?grant='+encodeURIComponent(key);
        if(agentJSON) return jsonPage({state:'waiting',code:data.code,expiresIn:300,
          instructions:'Покажи только код. Дождись подтверждения. Затем открой nextUrl напрямую. Не публикуй адрес и не отправляй его в поисковую строку.',
          nextUrl:href+'&format=json'});
        return page('<h1>Код подключения: '+escape(data.code)+'</h1><p>Покажи только код. Он действует 5 минут. Дождись подтверждения от пользователя. Не обновляй эту страницу.</p><p>После подтверждения перейди по ссылке «Открыть проект» ниже. Не отправляй адрес в поисковую строку и не показывай его пользователю.</p><a href="'+escape(href)+'">Открыть проект</a><p>URL для агента: <code>'+escape(href)+'</code></p>');
      }
      if (mode !== 'read') return page('Неизвестный режим.',400);
      let grant = url.searchParams.get('grant') || '';
      if (nonce !== null) {
        if (!/^[\w-]{43}$/.test(nonce)) return page('Скопируйте новый запрос в Замысле.',401);
        const credentials = webCredentials(o.secret,id,nonce);
        grant = credentials.token;
        const challenge = sha(id+':'+credentials.code);
        const isPending = async () => (await app.db.query(
          `select 1 from most_devices d join sessions s on s.token_hash=d.session_hash and s.expires_at>now()
           join memberships m on m.id=d.member_id and m.removed_at is null and m.user_id=s.user_id
           where d.project_id=$1 and d.device_hash=$2 and d.challenge_hash=$3 and d.expires_at>now()`,
          [id,sha(grant),challenge])).length > 0;
        let pending = await isPending();
        if (pending && readOnly) {
          rate('most-wait:'+meta.ip,60,60);
          const deadline = Date.now()+12000;
          meta.op='most.html.wait';
          while (pending && !request.signal.aborted && Date.now()<deadline) {
            await waitForApproval(challenge,request.signal,Math.min(3000,deadline-Date.now()));
            if (request.signal.aborted) break;
            pending = await isPending();
          }
          if (request.signal.aborted) return new Response(null,{status:499,headers});
          if (pending) {
            meta.op='most.html.wait_timeout';
            const fresh=origin+path+'?project='+encodeURIComponent(nonce)+'&retry='+randomUUID();
            if(agentJSON) return jsonPage({state:'waiting',nextUrl:fresh+'&format=json',
              instructions:'Только после подтверждения открой nextUrl. Не публикуй адрес.'},
              202);
            const retry = escape(fresh);
            return page('<h1>Ожидание подтверждения</h1><p>Покажи код с первой страницы. Только после подтверждения пользователем открой ссылку ниже.</p><a href="'+retry+'">Прочитать проект после подтверждения</a>',202);
          }
          // No notification grants access. Always revalidate membership, session and approval below.
          meta.op='most.html.resume';
        }
        if (pending && codeOnly) {
          meta.op='most.html.code';
          if(agentJSON) return jsonPage({state:'waiting',code:credentials.code,instructions:'Покажи только код. После подтверждения открой вторую ссылку.'});
          return page('<h1>Код подключения: '+credentials.code+'</h1><p>Покажи только восемь цифр. Код действует до пяти минут с момента выдачи запроса. Остановись. После «ввёл» открой вторую ссылку из исходного сообщения. Не обновляй первую. Не ищи ссылки в поисковой строке.</p>');
        }
        if (codeOnly) return page('Код уже использован или истёк. После подтверждения открой вторую ссылку. Если подтверждения не было, попроси новый запрос через «Скопировать запрос».',410);
        if (pending) {
          meta.op='most.html.pending';
          return page('<h1>Код подключения: '+credentials.code+'</h1><p>Покажи только код. После подтверждения снова открой исходную ссылку пользователя. Не публикуй адрес.</p>');
        }
      }
      if (!grant || grant.length > 256) return page('Откройте ссылку получения кода.',401);
      let user;
      try { user = await pairedUser(app,id,grant); }
      catch (e) {
        if (!(e instanceof Fault) || e.status !== 401) throw e;
        return page('<h1>Ожидание подтверждения или доступ истёк</h1><p>Повторно откройте этот адрес после подтверждения кода.</p>',401);
      }
      rate('user:' + user.userId,600,60);
      const action = url.searchParams.get('action') || 'overview';
      if (!['overview','mine','tasks','notes','context','search','get','history','tools','inspect','invoke','changes','file','job','jobs'].includes(action)) return page('Действие недоступно.',403);
      const raw: Record<string,string> = {action};
      for (const field of ['id','text','page','tool','args']) {
        const value = url.searchParams.get(field);
        if (value !== null) raw[field]=value;
      }
      const ctx = {userId:user.userId,channel:'web' as const};
      const address = (action:string,extra='') => origin+path+(nonce !== null ? (readOnly ? '?project=' : '?access=')+encodeURIComponent(nonce) : '?grant='+encodeURIComponent(grant))+'&action='+action+extra+(agentJSON?'&format=json':'');
      const link=(action:string,extra='')=>escape(address(action,extra));
      let resume='', continuation:string|undefined, data: {result:unknown};
      try {
        if (action==='jobs') {
          if (!user.automation) throw new Fault(403,'PROJECT_SCOPE','Очередь недоступна.');
          data={result:{items:await jobs.recent(user.pairingId)}};
        } else if (action==='job') {
          if (!user.automation) throw new Fault(403,'PROJECT_SCOPE','Очередь недоступна.');
          const job=await jobs.get(user.pairingId,url.searchParams.get('jobId')??'');
          data={result:job};
          if(job.state==='queued') continuation=address('job','&jobId='+job.jobId+'&retry='+randomUUID());
          if(continuation) resume='<a href="'+escape(continuation)+'">Проверить исполнение</a>';
        } else if (action==='changes') {
          const since=url.searchParams.get('since');
          if (!since) throw new Fault(422,'VALIDATION','Используйте ссылку изменений из обзора.');
          const delivery=await delta(app,ctx,id,since);
          data={result:delivery};
          continuation=delivery.reset ? address('overview','&retry='+randomUUID()) :
            address('changes','&since='+encodeURIComponent(delivery.cursor)+'&retry='+randomUUID());
          resume=delivery.reset ? '<a href="'+escape(continuation)+'">Обновить контекст</a>' :
            '<a href="'+escape(continuation)+'">'+
            (delivery.hasMore?'Следующая порция изменений':'Изменения после этого ответа')+'</a>';
        } else if (action==='file') {
          if (!user.automation && !user.expanded) throw new Fault(403,'PROJECT_SCOPE','Нет доступа к содержимому файлов.');
          const file=await filePage(ctx,id,url);
          data={result:file};
          if (file.nextPage) resume='<a href="'+link('file','&id='+file.id+'&page='+file.nextPage)+'">Следующая страница файла</a>';
        } else if (action === 'overview' || (action === 'search' && !raw.text?.trim())) {
          const manifest = await app.graph.manifest(ctx,id);
          const listed = await app.graph.list(ctx,{projectId:id,mode:'list',filters:{types:['task','note']},sort:'updated',limit:15,cursor:raw.page});
          data = {result:{project:{id,name:manifest.name,description:manifest.description},...listed}};
          continuation=address('changes','&since='+encodeURIComponent(manifest.cursor)+'&retry='+randomUUID());
          resume='<a href="'+escape(continuation)+'">Изменения с этого обзора</a>';
        } else {
          const result = await most(app,ctx,id,raw,'',meta.traceId,
            new Request(origin+path),new Headers({'Most-Write':user.automation?'save':'draft'}),false,user.expanded,async()=>{throw notFound();});
          data = await result.json() as {result:unknown};
        }
      } catch (e) {
        if (!(e instanceof Fault)) throw e;
        return page('<h1>Ошибка запроса</h1><p>'+escape(e.message)+'</p><a href="'+link('overview')+'">Вернуться к обзору проекта</a>',e.status);
      }
      if (action !== 'context' && !user.active) {
        const ttvMs = await activate(app,grant,id);
        if (ttvMs !== undefined) log({op:'most.activated',ttvMs});
      }
      // Tool cursors belong inside args. Replaying invoke without tool/args loses the query.
      const next = action==='invoke' ? undefined : (data.result as {nextCursor?:string}|null)?.nextCursor;
      const guide = action==='tools' || action==='inspect'
        ? '<p>Только чтение. Описание: action=inspect и tool. Вызов: action=invoke, tool и args (JSON в URL-кодировке, без projectId). Замените action, сохранив доступ. Для продолжения списка передайте nextCursor в args.cursor с прежними параметрами. '+
          '<a href="'+link('invoke','&tool=members&args=%7B%22op%22%3A%22list%22%7D')+'">Пример: состав команды</a></p>'+
          (action==='tools' ? (data.result as {tools:{name:string}[]}).tools.map(t=>
            '<a href="'+link('inspect','&tool='+encodeURIComponent(t.name))+'">'+escape(t.name)+'</a>').join(' ') : '')
        : '';
      const transport=(user.automation || user.expanded ? '<p>Чтение файлов: action=file, id и page от 1.</p>' : '')+
        (user.automation && nonce ? '<p>Для клиента с HTTP разрешена запись без подтверждения по запросу пользователя. POST на этот же путь с единственным параметром ?action=save. Заголовок Most-Project — значение project из исходного URL. JSON: {"requestId":"новый уникальный ключ","draft":объект или массив правок}. При повторе сохраните ключ и тело. Проверьте ok. Для отложенной обработки задач и заметок отправьте такое же тело на ?action=enqueue вместо save. Сохраните jobId. action=jobs возвращает последние 50 поручений. Для чтения вместо draft передайте call с tool и args из каталога GET. Чтобы дождаться следующего изменения, добавьте afterCursor из manifest. До события очередь этого подключения ждёт. Проверьте action=job и jobId на странице чтения. Только done означает успех. Для отмены ожидающего поручения POST ?action=cancel с jobId в JSON. Если доступен только просмотр ссылок, используйте черновик.</p>' : '');
      const reading='Подключение подтверждено. Код больше не нужен. Ответь по данным проекта. В обзоре до 15 последних задач и заметок. Пустая выборка не означает, что весь проект пуст. Для следующего визита сохрани ссылку изменений внутри чата. Если она потеряна, открой вторую ссылку исходного запроса для нового обзора.';
      if(agentJSON) return jsonPage({state:'ready',action,reading,draft:draftRules(origin+path,user),continuation,result:data.result,nextPage:next??null,
        ...(next?{nextUrl:address(action,'&page='+encodeURIComponent(next)+(raw.text?.trim()?'&text='+encodeURIComponent(raw.text):''))}:{})});
      return page('<h1>МОСТ — чтение проекта</h1><p>'+reading+'</p><nav>'+['overview','mine','tasks','notes','context','history','tools'].map(a=>'<a href="'+link(a)+'">'+a+'</a>').join(' ')+'</nav>'+resume+transport+guide+'<p>overview — последние задачи и заметки всего проекта; mine — только назначенные вам задачи. Для поиска добавьте action=search и text, кодируя поисковую фразу через URL-encoding. Пустой поиск возвращает обзор. Для объекта action=get и id.</p>'+draftGuide(escape(origin+path),user)+'<pre>'+escape(JSON.stringify(data.result,null,2) ?? '')+'</pre>'+(next?'<a href="'+link(action,'&page='+encodeURIComponent(next)+(raw.text?.trim()?'&text='+encodeURIComponent(raw.text):''))+'">Следующая страница</a>':''));
    }
    if (path.endsWith('/device')) {
      sameOrigin(request);
      if (request.method !== 'POST') throw notFound();
      const body = await json(request, 1024);
      const action = body?.action;
      if (action === 'snapshot') {
        meta.op='most.snapshot';
        rate('snapshot:'+meta.ip,30,300);
        return snapshot(app,id,cookie(request),origin,headers);
      }
      if (action === 'issue') {
        meta.op='most.html.issue';
        rate('issue:'+meta.ip,60,300);
        return issueLink(app,id,cookie(request),o.secret,headers);
      }
      if (action === 'status') rate('status:' + meta.ip, 240, 60);
      else if (action === 'revoke') rate('revoke:' + meta.ip, 60, 60);
      else rate('pair:' + meta.ip, 15, 300);
      if (['pair','approve','status','revoke'].includes(action)) meta.op = 'most.' + action;
      const response = await device(app, id, cookie(request), body, headers, (key) =>
        headers.set('Set-Cookie', cookieValue(deviceName, key, 604800, 'Strict')),
      );
      if (action === 'approve' && response.ok) {
        approvals.get(sha(id+':'+body.code))?.forEach(wake => wake());
      }
      return response;
    }
    const post = request.method === 'POST',
      accept = request.headers.get('accept') || '*/*';
    const mime = post ? 'application/json' : negotiate(accept);
    if (mime === 'text/html') {
      headers.set('Content-Type', 'text/html; charset=utf-8');
      const html = await readFile(join(publicDir, 'agent.html'), 'utf8');
      return new Response(request.method === 'HEAD' ? null : html.replaceAll('__MOST_URL__', path), { headers });
    }
    const token = request.headers.get('authorization');
    if (post && (request.headers.has('origin') || (!token && (cookie(request) || cookie(request, deviceName)))))
      sameOrigin(request);
    const delegated = !token && !cookie(request) && cookie(request, deviceName);
    let activated = false, expanded = !delegated;
    const identity = async (): Promise<Ctx> =>
      token
        ? { userId: (await oauth.authenticate(token)).userId, channel: 'mcp' }
        : cookie(request)
          ? { userId: await access.sessionUser(cookie(request)), channel: 'web' }
          : await pairedUser(app, id, cookie(request, deviceName)).then(user => {
              expanded = user.expanded;
              activated = user.active;
              return { userId: user.userId, channel: 'web' as const };
            });
    const ctx = await identity();
    rate('user:' + ctx.userId, 600, 60);
    const since = request.headers.get('most-cursor') ?? '';
    if (request.method === 'GET' && url.searchParams.get('action') === 'wait_for_team_event') {
      meta.op = 'most.wait';
      return waitForEvent(app, identity, ctx, id, since, request, headers, Number(url.searchParams.get('timeout') ?? 30));
    }
    if (mime === 'text/event-stream') {
      // The standalone MOST feed isn't an MCP JSON-RPC notification stream.
      if (request.headers.has('mcp-protocol-version')) return new Response(null, { status: 405, headers });

      if (request.method === 'HEAD') {
        await graph.manifest(ctx, id);
        headers.set('Content-Type', mime);
        return new Response(null, { headers });
      }
      return stream(
        app,
        identity,
        ctx,
        id,
        request.headers.get('last-event-id') || since || url.searchParams.get('since') || '',
        request,
        headers,
      );
    }
    const raw = post ? await json(request.clone()) : Object.fromEntries(url.searchParams);
    if (post && raw?.jsonrpc === '2.0') {
      if (!token) throw new Fault(401, 'UNAUTHORIZED', 'MCP требует OAuth.');
      if (raw.method === 'tools/call' && raw.params?.arguments?.projectId !== id)
        throw new Fault(403, 'PROJECT_SCOPE', 'Запросите этот проект.');
      if (['events/subscribe','events/unsubscribe'].includes(raw.method) && raw.params?.arguments?.projectId !== id)
        throw new Fault(403, 'PROJECT_SCOPE', 'Запросите этот проект.');
      await graph.manifest(ctx, id);
      return mcp(request, meta, id);
    }
    const result = await most(app, ctx, id, raw, since, meta.traceId, request, headers, !token && !!cookie(request), expanded,
      async (route, args) => {
        const {id:objectId,type,params={}}=args;
        if (route === 'POST /query') params.projectId=id;
        if (route === 'POST /projects' && delegated) {
          rate('most-create:'+ctx.userId,10,300);
          // Namespace retries to this grant. Never attach an existing account project.
          params.requestId = sha(JSON.stringify(['most', delegated, params.requestId]));
        }
        const data = await handlers[route]({ctx,ip:meta.ip,traceId:meta.traceId,
          p:{projectId:id,id:objectId,type},q:params,b:params,setCookie:()=>{throw notFound();}});
        if (route !== 'POST /projects') return data;
        const project = data as {id:string};
        if (delegated) {
          const child = sha(JSON.stringify(['child',delegated,project.id]));
          await o.db.transaction(async tx => {
            const [parent] = await tx.query(
              `select device_hash from most_devices where device_hash=$1 and expanded and expires_at>now() for update`,
              [sha(delegated)]);
            if (!parent) throw new Fault(401,'UNAUTHORIZED','Срок доступа истёк.');
            const [first] = await tx.query(
              'insert into most_issued(parent_hash,project_id) values ($1,$2) on conflict do nothing returning project_id',
              [sha(delegated),project.id]);
            if (first) await tx.query(
              `insert into most_devices(device_hash,project_id,member_id,session_hash,expires_at,expanded,parent_hash,activated_at)
               select $1,$2,m.id,d.session_hash,d.expires_at,true,d.device_hash,now()
               from most_devices d join memberships m on m.project_id=$2 and m.user_id=$3 and m.removed_at is null
               where d.device_hash=$4`,
              [sha(child),project.id,ctx.userId,sha(delegated)]);
            const [grant] = await tx.query('select 1 from most_devices where device_hash=$1',[sha(child)]);
            if (!grant) throw new Fault(403,'PROJECT_SCOPE','Доступ к созданному проекту отозван.');
          });
          headers.append('Set-Cookie',cookieValue((secure?'__Host-':'')+'most_'+project.id,child,604800,'Strict'));
        }
        return {...project,href:origin+'/most/'+project.id};
      });
    const read = request.method === 'GET' && result.status === 200 && !['context','changes','describe'].includes(raw.action);
    if (delegated && read && !activated) {
      const ttvMs = await activate(app, delegated, id);
      if (ttvMs !== undefined) log({ op: 'most.activated', ttvMs });
    }
    if (read || raw.action === 'write' || raw.action === 'call') meta.op = delegated || token ? 'most.agent' : 'most.web';
    return result;
  }

  /** Второй аргумент передаёт @hono/node-server. */
  async function fetch(request: Request, env?: { incoming?: { socket?: { remoteAddress?: string } } }): Promise<Response> {
    const url = new URL(request.url), meta: Meta = { traceId: randomUUID(), op: 'static', code: 'ok', ip: clientIp(request, env?.incoming?.socket?.remoteAddress, o.proxied) }, started = performance.now();
    let response: Response;
    try {
      const path = url.pathname;
      if (path.startsWith('/api/v1/')) response = await api(request, url, meta.traceId, meta);
      else if (path.startsWith('/auth/social/')) response = await socialRoute(request, url, meta);
      else if (path.startsWith('/most/')) response = await bridge(request,url,meta);
      else if (path === '/mcp') response = await mcp(request, meta);
      else if (path.startsWith('/oauth/') || path.startsWith('/.well-known/')) response = await oauthRoute(request, url, meta);
      else if (path.startsWith('/files/') && ['GET', 'PUT'].includes(request.method)) response = await transfer(request, url, meta);
      else if (path === '/infobot' && request.method === 'POST') {
        meta.op = 'infobot';
        sameOrigin(request);
        rate('bot-read:'+meta.ip, 150, 60);
        const body = await json(request, 30000);
        if (body?.question !== undefined || body?.material !== undefined || body?.reindexId !== undefined)
          rate('bot-ask:'+meta.ip, 6, 60);
        const data = await chat(o.db, graph, request.headers.get('X-Chat-Key') ?? '', () => access.sessionUser(cookie(request)),
          body, meta.traceId, bot.projectId, bot.nodeId, kind => {
            if (kind === 'material') rate('bot-material', 10, 600);
            rate('bot-queue', 30, 600);
          });
        response = Response.json(data, { headers: { ...SECURITY, 'Cache-Control':'no-store' } });
      }
      else if ((path === '/invite.png' || (path === '/' && url.searchParams.has('card'))) && ['GET','HEAD'].includes(request.method)) {
        const id = url.searchParams.get('card') ?? '';
        const image = path === '/invite.png';
        const headers = { ...SECURITY, 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Content-Type': image ? 'image/png' : 'text/html; charset=utf-8' };
        rate('invite-card:'+meta.ip, 90, 60);
        const [card] = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) ? await o.db.query<{name:string;icon:string}>(
          `select p.name, p.icon from invitations i join projects p on p.id = i.project_id
           join memberships m on m.id = i.created_by where i.id=$1 and i.revoked_at is null
           and i.used_at is null and i.expires_at > now() and m.removed_at is null`, [id]) : [];
        if (image) {
          if (!card) throw notFound('Приглашение недоступно.');
          rate('invite-images', 120, 60);
          response = new Response(request.method === 'HEAD' ? null : new Uint8Array(await inviteImage(card.name, card.icon)), { headers });
        } else {
          const html = await readFile(join(publicDir, 'index.html'), 'utf8');
          response = new Response(request.method === 'HEAD' ? null : html.replace('</head>', () => (card ? inviteMeta(origin, id, card.name) : '') + '</head>'), { headers });
        }
      }
      else if (['GET','HEAD'].includes(request.method) && (path==='/robots.txt'||path==='/most-check')) {
        const robots=path==='/robots.txt';
        const content=robots ? [
          'User-agent: *','Allow: /','Disallow: /api/','Disallow: /oauth/','Disallow: /auth/',
          'Disallow: /files/','Disallow: /mcp',''
        ].join('\n') :
          '<!doctype html><html lang="ru"><meta charset="utf-8"><title>Замысел · Проверка МОСТа</title>'+
          '<main><h1>Проверка чтения МОСТа</h1><p>Публичная страница проверки веб-доступа. Она не подключает ассистента к проекту и не выдаёт код доступа.</p>'+
          '<p>Идентификатор ответа сервера: '+meta.traceId+'</p></main></html>';
        meta.op=robots?'web.robots':'most.check';
        response=new Response(request.method==='HEAD'?null:content,{headers:{...SECURITY,
          'Content-Type':(robots?'text/plain':'text/html')+'; charset=utf-8',
          'Cache-Control':robots?'public, max-age=300':'no-store'}});
      }
      else if (path === '/health') response = Response.json({ ok: true });
      else if (path === '/ready') response = await ready();
      else {
        const name = path === '/' ? 'index.html' : path.slice(1);
        if (request.method !== 'GET' || !assets.has(name)) throw notFound('Страница не найдена.');
        response = new Response(await readFile(join(publicDir, name)), { headers: { ...SECURITY, 'Content-Type': MIME[extname(name)] ?? 'application/octet-stream', 'Cache-Control': name.endsWith('.woff2') ? 'public, max-age=31536000, immutable' : 'no-cache' } });
      }
    } catch (e) {
      if (!(e instanceof Fault || e instanceof URIError)) console.error(JSON.stringify({ level: 'error', op: meta.op, traceId: meta.traceId, error: (e as Error).message }));
      const f = e instanceof Fault ? e : e instanceof URIError ? notFound('Некорректный адрес.') : new Fault(500, 'INTERNAL', 'Внутренняя ошибка. Повторите запрос.');
      meta.code = f.code;
      response = Response.json({ error: { code: f.code, message: f.message, traceId: meta.traceId, details: f.details } }, { status: f.status, headers: { 'Cache-Control': 'no-store', ...SECURITY,
        ...(f.status === 429 ? { 'Retry-After': String(f.details.retryAfter) } : {}),
        ...(f.status === 401 && (url.pathname === '/mcp' || url.pathname.startsWith('/most/')) ? { 'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="mcp"` } : {}) } });
    }
    if (meta.op !== 'static') log({ op: meta.op, status: response.status, code: meta.code, ms: Math.round(performance.now() - started), bytes: meta.bytes, traceId: meta.traceId });
    return response;
  }
  const app = { jobs, runs, db: o.db, origin, access, graph, search, files, oauth, events, fetch, createProject, reportNode };
  return app;
}
type Meta = { traceId: string; op: string; code: string; ip: string; bytes?: number };

/** Адрес для лимитов. За прокси берётся последний адрес X-Forwarded-For: его дописал сам прокси, остальные клиент может подделать. IPv6 считается подсетью /64. */
function clientIp(request: Request, socket = '', proxied = false) {
  const ip = (proxied && request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() || socket).replace(/^::ffff:/i, '');
  return ip.includes(':') ? [...ip.split('::')[0].split(':'), '0', '0', '0', '0'].slice(0, 4).join(':') : ip;
}

function parse(schema: NonNullable<Endpoint['body']>, input: unknown) {
  const r = schema.safeParse(input);
  if (r.success) return r.data as any;
  const issue = r.error.issues[0];
  throw new Fault(422, 'VALIDATION', `Проверьте поле «${issue.path.join('.') || 'запрос'}»: ${issue.message}`, { path: issue.path.join('.'), issues: r.error.issues.slice(0, 10).map(i => ({ path: i.path.join('.'), message: i.message })) });
}
async function readBytes(request:Request,max:number) {
  const chunks: Uint8Array[] = []; let size = 0;
  for await (const chunk of request.body ?? []) { size += chunk.length; if (size > max) throw new Fault(413, 'TOO_LARGE', 'Слишком большой запрос.'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
async function json(request: Request, max = LIMITS.jsonBytes): Promise<any> {
  const raw = (await readBytes(request,max)).toString(), type = request.headers.get('content-type')?.split(';')[0];
  if (type === 'application/x-www-form-urlencoded') return Object.fromEntries(new URLSearchParams(raw));
  try { const v = JSON.parse(raw); if (type === 'application/json' && v && typeof v === 'object') return v; } catch { /* ниже */ }
  throw new Fault(422, 'VALIDATION', 'Нужен корректный JSON с Content-Type: application/json.');
}
