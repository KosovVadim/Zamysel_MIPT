// OAuth 2.1 для личных MCP-клиентов: DCR, Authorization Code + PKCE S256, вращаемые refresh-токены. В базе только хеши.
// Основа — модуль OAuth предыдущей версии «Замысла» (LICENSE-Zamysel.txt); отличие: клиент связывается с человеком, а не с одним проектом.
import { createHash, randomUUID } from 'node:crypto';
import { isUuid, secret, sha, type Access } from './access.ts';
import { Fault } from './contract.ts';
import type { Database } from './db.ts';

const grantError = () => new Fault(400, 'invalid_grant', 'Код или токен недействителен. Подключите клиент заново.');
const bad = (code: string, message = '') => new Fault(400, code, message);
/** https либо адрес на устройстве самого пользователя (RFC 8252). */
function redirectAllowed(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || !URL.canParse(value)) return false;
  const u = new URL(value);
  return !u.hash && !u.username && !u.password && (u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)));
}

/** Приложение на компьютере каждый раз слушает новый порт, поэтому для loopback порт не сравнивается (RFC 8252, 7.3). */
function sameRedirect(registered: string, asked: string) {
  if (registered === asked) return true;
  if (!redirectAllowed(asked)) return false;
  const a = new URL(registered), b = new URL(asked);
  if (a.protocol !== 'http:' || b.protocol !== 'http:') return false;
  a.port = b.port = '';
  return a.href === b.href;
}

export class OAuth {
  db: Database; access: Access; origin: string;
  constructor(db: Database, access: Access, origin: string) { this.db = db; this.access = access; this.origin = origin; }

  async authenticate(header: string | null) {
    const token = /^Bearer (zam_[A-Za-z0-9_-]{43})$/.exec(header ?? '')?.[1];
    const [g] = token ? await this.db.query<{ id: string; user_id: string }>(`select g.id, g.user_id from oauth_tokens t join oauth_grants g on g.id = t.grant_id
      where t.access_hash = $1 and t.expires_at > now() and not g.revoked`, [sha(token)]) : [];
    if (!g) throw new Fault(401, 'UNAUTHORIZED', 'Подключите клиент к «Замыслу» заново.');
    await this.db.query(`update oauth_grants set last_used_at = now() where id = $1 and (last_used_at is null or last_used_at < now() - interval '1 minute')`, [g.id]);
    return {userId:g.user_id,grantId:g.id};
  }
  metadata(path: string) {
    const o = this.origin;
    if (path === '/.well-known/oauth-authorization-server') return { issuer: o, authorization_endpoint: `${o}/oauth/authorize`, token_endpoint: `${o}/oauth/token`, registration_endpoint: `${o}/oauth/register`, revocation_endpoint: `${o}/oauth/revoke`,
      response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], scopes_supported: ['mcp'], authorization_response_iss_parameter_supported: true };
    if (['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'].includes(path)) return { resource: `${o}/mcp`, authorization_servers: [o], bearer_methods_supported: ['header'], scopes_supported: ['mcp'], resource_name: 'Физтех.Замысел' };
    return null;
  }
  async register(body: any) {
    if (!Array.isArray(body.redirect_uris) || !body.redirect_uris.length || body.redirect_uris.length > 5 || !body.redirect_uris.every(redirectAllowed)) throw bad('invalid_redirect_uri');
    if (body.token_endpoint_auth_method && body.token_endpoint_auth_method !== 'none') throw bad('invalid_client_metadata', 'Поддерживаются только публичные клиенты.');
    const id = randomUUID(), name = typeof body.client_name === 'string' && body.client_name.trim() ? body.client_name.trim().slice(0, 120) : 'MCP-клиент';
    // Регистрации, которыми никто не воспользовался, не копятся.
    await this.db.query(`delete from oauth_clients c where created_at < now() - interval '1 day' and not exists (select 1 from oauth_grants g where g.client_id = c.id)`);
    await this.db.query('insert into oauth_clients(id, name, redirect_uris) values ($1,$2,$3::jsonb)', [id, name, JSON.stringify(body.redirect_uris)]);
    return { client_id: id, client_name: name, redirect_uris: body.redirect_uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] };
  }
  async authorize(p: URLSearchParams) {
    const clientId = p.get('client_id') ?? '', redirect = p.get('redirect_uri') ?? '';
    const [client] = isUuid(clientId) ? await this.db.query<{ redirect_uris: string[] }>('select redirect_uris from oauth_clients where id = $1', [clientId]) : [];
    if (!client?.redirect_uris.some(r => sameRedirect(r, redirect))) throw bad('invalid_request', 'Неизвестный клиент или адрес возврата.');
    if (p.get('response_type') !== 'code' || p.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(p.get('code_challenge') ?? '')) throw bad('invalid_request', 'Нужен PKCE S256.');
    if (p.has('resource') && p.get('resource')!.replace(/\/$/, '') !== `${this.origin}/mcp`) throw bad('invalid_target');
    const id = secret();
    await this.db.query('delete from oauth_requests r where expires_at < now() and not exists (select 1 from oauth_codes c where c.request_id = r.id)');
    await this.db.query(`insert into oauth_requests(id, client_id, redirect_uri, state, challenge, expires_at) values ($1,$2,$3,$4,$5, now() + interval '15 minutes')`, [id, clientId, redirect, (p.get('state') ?? '').slice(0, 2000), p.get('code_challenge')]);
    return `${this.origin}/?oauth_request=${id}`;
  }
  async consentInfo(id: string) {
    const [r] = await this.db.query('select r.redirect_uri, c.name from oauth_requests r join oauth_clients c on c.id = r.client_id where r.id = $1 and not r.used and r.expires_at > now()', [id]);
    if (!r) throw new Fault(410, 'REQUEST_EXPIRED', 'Запрос на подключение истёк. Начните подключение в клиенте заново.');
    return { client: r.name as string, returnTo: new URL(r.redirect_uri).host };
  }
  consent(userId: string, id: string, approve: boolean) {
    return this.db.transaction(async tx => {
      const [r] = await tx.query('update oauth_requests set used = true where id = $1 and not used and expires_at > now() returning *', [id]);
      if (!r) throw new Fault(410, 'REQUEST_EXPIRED', 'Запрос на подключение истёк. Начните подключение в клиенте заново.');
      const target = new URL(r.redirect_uri);
      if (r.state) target.searchParams.set('state', r.state);
      target.searchParams.set('iss', this.origin); // RFC 9207: клиент убеждается, что ответ пришёл от этого сервера
      if (!approve) { target.searchParams.set('error', 'access_denied'); return { redirect: target.href }; }
      const grant = randomUUID(), code = secret();
      await tx.query('insert into oauth_grants(id, client_id, user_id) values ($1,$2,$3)', [grant, r.client_id, userId]);
      await tx.query(`insert into oauth_codes(hash, grant_id, request_id, expires_at) values ($1,$2,$3, now() + interval '5 minutes')`, [sha(code), grant, id]);
      target.searchParams.set('code', code);
      return { redirect: target.href };
    });
  }
  async token(body: any) {
    const out = await this.db.transaction(async tx => {
      let grantId: string;
      if (body.grant_type === 'authorization_code') {
        const [c] = await tx.query(`select c.*, r.client_id, r.redirect_uri, r.challenge from oauth_codes c join oauth_requests r on r.id = c.request_id where c.hash = $1 and c.expires_at > now() for update of c`, [sha(String(body.code ?? ''))]);
        if (!c || c.client_id !== body.client_id || c.redirect_uri !== body.redirect_uri || !/^[A-Za-z0-9._~-]{43,128}$/.test(body.code_verifier ?? '')
          || createHash('sha256').update(body.code_verifier).digest('base64url') !== c.challenge) throw grantError();
        if (c.used) { await tx.query('update oauth_grants set revoked = true where id = $1', [c.grant_id]); return null; }
        await tx.query('update oauth_codes set used = true where hash = $1', [c.hash]);
        grantId = c.grant_id;
      } else if (body.grant_type === 'refresh_token') {
        const [t] = await tx.query(`select t.*, g.client_id from oauth_tokens t join oauth_grants g on g.id = t.grant_id where t.refresh_hash = $1 and t.refresh_expires_at > now() for update of t`, [sha(String(body.refresh_token ?? ''))]);
        if (!t || t.client_id !== body.client_id) throw grantError();
        // Повтор использованного refresh-токена означает утечку: подключение отзывается целиком.
        if (t.refresh_used) { await tx.query('update oauth_grants set revoked = true where id = $1', [t.grant_id]); return null; }
        await tx.query('update oauth_tokens set refresh_used = true where id = $1', [t.id]);
        grantId = t.grant_id;
      } else throw bad('unsupported_grant_type');
      const [g] = await tx.query('select id from oauth_grants where id = $1 and not revoked', [grantId]);
      if (!g) throw grantError();
      const access = `zam_${secret()}`, refresh = `zamr_${secret()}`;
      await tx.query('delete from oauth_tokens where grant_id = $1 and refresh_expires_at < now()', [grantId]);
      await tx.query(`insert into oauth_tokens(id, grant_id, access_hash, refresh_hash, expires_at, refresh_expires_at) values ($1,$2,$3,$4, now() + interval '1 hour', now() + interval '30 days')`, [randomUUID(), grantId, sha(access), sha(refresh)]);
      return { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: 3600, scope: 'mcp' };
    });
    if (!out) throw grantError(); // отзыв уже зафиксирован
    return out;
  }
  async revoke(body: any) {
    const hash = sha(String(body.token ?? ''));
    await this.db.query('update oauth_grants set revoked = true where client_id::text = $1 and id in (select grant_id from oauth_tokens where access_hash = $2 or refresh_hash = $2)', [String(body.client_id ?? ''), hash]);
    return {};
  }
}
