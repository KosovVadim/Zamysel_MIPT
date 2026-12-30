import * as oauth from 'oauth4webapi';
import { isUuid, secret, sha, type Access } from './access.ts';
import type { Database } from './db.ts';

export const socialProviders = ['github', 'google'] as const;
export type SocialProvider = typeof socialProviders[number];
type Credentials = { clientId: string; clientSecret: string };
export type SocialSignInConfig = Partial<Record<SocialProvider, Credentials>>;

const servers = {
  github: {
    issuer: 'https://github.com',
    authorization_endpoint: 'https://github.com/login/oauth/authorize',
    token_endpoint: 'https://github.com/login/oauth/access_token',
  },
  google: {
    issuer: 'https://accounts.google.com',
    authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    token_endpoint: 'https://oauth2.googleapis.com/token',
    jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
  },
} satisfies Record<SocialProvider, oauth.AuthorizationServer>;

const tokenFormat = /^[A-Za-z0-9_-]{43}$/;
const failed = '/?signin_error=1';

function returnPath(value: string | null) {
  if (!value?.startsWith('/') || value.startsWith('//')) return '/';
  const url = URL.parse(value, 'https://local.invalid');
  if (!url || url.origin !== 'https://local.invalid' || url.pathname !== '/') return '/';
  const consent = url.searchParams.get('oauth_request');
  if (consent && tokenFormat.test(consent)) return `/?oauth_request=${consent}`;
  const most = url.searchParams.get('most');
  if (most && isUuid(most)) return `/?most=${most}`;
  const route = /^#\/p\/([^/]+)(?:\/o\/([^/]+)|\/(?:nodes|memory|graph))?$/.exec(url.hash);
  if (route && isUuid(route[1]) && (!route[2] || isUuid(route[2]))) return `/${url.hash}`;
  return '/';
}

function failure(path: string) {
  const url = new URL(path, 'https://local.invalid');
  url.searchParams.set('signin_error', '1');
  return `${url.pathname}${url.search}${url.hash}`;
}

function displayName(value: unknown, fallback: string) {
  return (typeof value === 'string' ? value.trim().slice(0, 120) : '') || fallback;
}

export class SocialSignIn {
  #db: Database;
  #access: Access;
  #origin: string;
  #config: SocialSignInConfig;
  #providerFetch: typeof globalThis.fetch;

  constructor(db: Database, access: Access, origin: string, config: SocialSignInConfig, providerFetch = globalThis.fetch) {
    this.#db = db;
    this.#access = access;
    this.#origin = origin;
    this.#config = config;
    this.#providerFetch = providerFetch;
  }

  enabled() { return socialProviders.filter(provider => this.#config[provider]); }

  #callbackUrl(provider: SocialProvider) { return `${this.#origin}/auth/social/${provider}/callback`; }

  async start(provider: SocialProvider, returnTo: string | null) {
    const credentials = this.#config[provider]!;
    const state = oauth.generateRandomState(), verifier = oauth.generateRandomCodeVerifier();
    const nonce = oauth.generateRandomNonce(), browser = secret();
    const authorization = new URL(servers[provider].authorization_endpoint);
    authorization.search = new URLSearchParams({
      client_id: credentials.clientId, redirect_uri: this.#callbackUrl(provider), response_type: 'code',
      state, code_challenge: await oauth.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
      ...(provider === 'google' ? { scope: 'openid profile', nonce } : { scope: '' }),
    }).toString();
    await this.#db.query('delete from social_sign_in_attempts where expires_at <= now()');
    await this.#db.query(`insert into social_sign_in_attempts
      (state_hash, browser_hash, provider, verifier, nonce, return_path, expires_at)
      values ($1,$2,$3,$4,$5,$6, now() + interval '10 minutes')`,
    [sha(state), sha(browser), provider, verifier, nonce, returnPath(returnTo)]);
    return { location: authorization.href, browser };
  }

  async finish(provider: SocialProvider, params: URLSearchParams, browser: string | undefined) {
    const state = params.get('state');
    if (!state || !browser || !tokenFormat.test(state) || !tokenFormat.test(browser)) return { location: failed };
    const [attempt] = await this.#db.query<{ verifier: string; nonce: string; return_path: string }>(`
      delete from social_sign_in_attempts where state_hash = $1 and browser_hash = $2
      and provider = $3 and expires_at > now() returning verifier, nonce, return_path`,
    [sha(state), sha(browser), provider]);
    if (!attempt) return { location: failed };

    let identity: { subject: string; name: string };
    try {
      identity = await this.#profile(provider, params, state, attempt.verifier, attempt.nonce);
    } catch {
      return { location: failure(attempt.return_path) };
    }
    const user = await this.#access.signInWithProvider(provider, identity.subject, identity.name);
    return { location: attempt.return_path, token: await this.#access.openSession(user.id) };
  }

  async #profile(provider: SocialProvider, params: URLSearchParams, state: string, verifier: string, nonce: string) {
    const as = servers[provider], { clientId, clientSecret } = this.#config[provider]!;
    const client = { client_id: clientId };
    const options = { [oauth.customFetch]: this.#providerFetch, signal: AbortSignal.timeout(10_000) };
    const callback = oauth.validateAuthResponse(as, client, params, state);
    const response = await oauth.authorizationCodeGrantRequest(as, client, oauth.ClientSecretPost(clientSecret),
      callback, this.#callbackUrl(provider), verifier, options);
    const tokens = await oauth.processAuthorizationCodeResponse(as, client, response,
      provider === 'google' ? { expectedNonce: nonce } : undefined);
    if (provider === 'google') {
      const claims = oauth.getValidatedIdTokenClaims(tokens);
      if (!claims?.sub || claims.sub.length > 255) throw new Error('Google identity missing');
      await oauth.validateApplicationLevelSignature(as, response, options);
      return { subject: claims.sub, name: displayName(claims.name, 'Пользователь Google') };
    }
    const profile = await this.#providerFetch('https://api.github.com/user', {
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${tokens.access_token}` },
      redirect: 'error', signal: AbortSignal.timeout(10_000),
    });
    if (!profile.ok) throw new Error('GitHub profile unavailable');
    const data = await profile.json() as { id?: number; login?: string; name?: string } | null;
    if (!data?.id || !Number.isSafeInteger(data.id) || data.id < 1) throw new Error('GitHub identity missing');
    return { subject: String(data.id), name: displayName(data.name, displayName(data.login, 'Пользователь GitHub')) };
  }
}
