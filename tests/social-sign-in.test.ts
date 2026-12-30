import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/app.ts';
import { migrate, openDatabase } from '../src/db.ts';
import type { SocialProvider } from '../src/social-sign-in.ts';
import { testDatabase } from './helpers.ts';

test('GitHub and Google sign-in create isolated accounts and reject replay and forged identity', async t => {
  const { url, drop } = await testDatabase(), db = await openDatabase({ url });
  const dir = await mkdtemp(join(tmpdir(), 'zamysel-social-'));
  const origin = 'https://zamysel.example';
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const challenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
  const grants = new Map<string, URLSearchParams>();
  let exchanges = 0;

  const providerFetch: typeof globalThis.fetch = async (input, options) => {
    const endpoint = String(input);
    if (endpoint === 'https://api.github.com/user') {
      assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer github-token');
      return Response.json({ id: 12, login: 'existing', name: 'Same name' });
    }
    if (endpoint === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [jwk] });
    assert.ok(['https://github.com/login/oauth/access_token', 'https://oauth2.googleapis.com/token'].includes(endpoint));
    exchanges++;
    const body = new URLSearchParams(String(options?.body));
    const code = body.get('code')!, grant = grants.get(code)!;
    assert.equal(challenge(body.get('code_verifier')!), grant.get('code_challenge'));
    assert.equal(body.get('redirect_uri'), grant.get('redirect_uri'));
    assert.equal(body.get('client_id'), grant.get('client_id'));
    const token = { access_token: 'github-token', token_type: 'bearer' };
    if (endpoint.startsWith('https://github.com/')) return Response.json(token);
    const now = Math.floor(Date.now() / 1000);
    const claims = encode({
      iss: 'https://accounts.google.com', sub: '12', aud: 'google-id', iat: now, exp: now + 60,
      nonce: grant.get('nonce'), name: 'Same name',
    });
    const jwt = `${encode({ alg: 'RS256', kid: 'test-key' })}.${claims}`;
    const signature = sign('RSA-SHA256', Buffer.from(code === 'forged' ? jwt + 'x' : jwt), privateKey).toString('base64url');
    return Response.json({ ...token, id_token: `${jwt}.${signature}` });
  };
  const app = await createApp({
    db, publicUrl: origin, secret: 'test-secret', filesDir: dir, embedder: null, providerFetch,
    socialSignIn: {
      github: { clientId: 'github-id', clientSecret: 'github-secret' },
      google: { clientId: 'google-id', clientSecret: 'google-secret' },
    },
  });
  t.after(async () => { await app.files.stop(); await db.close(); await drop(); await rm(dir, { recursive: true, force: true }); });
  await migrate(db);
  assert.deepEqual(await (await app.fetch(new Request(`${origin}/api/v1/auth/providers`))).json(), { providers: ['github', 'google'] });

  const start = async (provider: SocialProvider, code: string, returnTo = '/') => {
    const path = `/auth/social/${provider}`;
    const first = await app.fetch(new Request(`${origin}${path}/start?${new URLSearchParams({ return_to: returnTo })}`));
    assert.equal(first.status, 303);
    const authorization = new URL(first.headers.get('location')!);
    const params = authorization.searchParams;
    assert.equal(params.get('code_challenge_method'), 'S256');
    grants.set(code, params);
    const stateCookie = first.headers.getSetCookie()[0];
    assert.match(stateCookie, /HttpOnly; SameSite=Lax; Path=\/; Max-Age=600; Secure/);
    const callback = `${origin}${path}/callback?${new URLSearchParams({ state: params.get('state')!, code })}`;
    return {
      finish: (cookie = stateCookie.split(';')[0]) => app.fetch(new Request(callback, { headers: { Cookie: cookie } })),
    };
  };

  const me = async (result: Response) => {
    assert.equal(result.status, 303);
    const session = result.headers.getSetCookie()[0];
    assert.match(session, /__Host-zamysel_session=.*; HttpOnly; SameSite=Strict;.*Secure/);
    const cookie = session.split(';')[0];
    const response = await app.fetch(new Request(`${origin}/api/v1/me`, { headers: { Cookie: cookie } }));
    assert.equal(response.status, 200);
    return { user: (await response.json()).user, cookie };
  };

  const local = await app.access.createUser({ login: 'existing', name: 'Same name', password: 'local-test-password' });
  await app.createProject({ userId: local.id, channel: 'system' }, { name: 'Private', requestId: 'private-project' });
  const first = await start('github', 'github-first', '//elsewhere.example');
  assert.equal((await first.finish('')).headers.get('location'), '/?signin_error=1');
  assert.equal(exchanges, 0);
  const github = await first.finish();
  assert.equal(github.headers.get('location'), '/');
  const { user, cookie } = await me(github);
  assert.notEqual(user.id, local.id, 'an identical profile name or login never claims a local account');
  assert.equal((await first.finish()).headers.get('location'), '/?signin_error=1');
  assert.equal(exchanges, 1);
  const projects = await app.fetch(new Request(`${origin}/api/v1/projects`, { headers: { Cookie: cookie } }));
  assert.deepEqual((await projects.json()).items, []);
  assert.equal((await me(await (await start('github', 'github-return')).finish())).user.id, user.id);
  for (const suffix of ['nodes', 'memory', 'graph']) {
    const path = '/#/p/' + local.id + '/' + suffix;
    assert.equal((await (await start('github', suffix, path)).finish()).headers.get('location'), path);
  }
  const most = '/?most=' + local.id;
  assert.equal((await (await start('github', 'most', most + '&login=1')).finish()).headers.get('location'), most);
  assert.equal((await (await start('github', 'other', '/#/p/' + local.id + '/other')).finish()).headers.get('location'), '/');
  await assert.rejects(app.access.login(user.login, 'local-test-password'), { status: 401 });
  assert.equal((await app.access.login(local.login, 'local-test-password')).id, local.id);

  const returnTo = `/?oauth_request=${'a'.repeat(43)}`;
  const google = await (await start('google', 'google-first', returnTo)).finish();
  assert.equal(google.headers.get('location'), returnTo);
  const googleUser = (await me(google)).user;
  assert.notEqual(googleUser.id, user.id, 'the same subject is scoped to its provider');
  assert.equal((await me(await (await start('google', 'google-return')).finish())).user.id, googleUser.id);
  const forged = await (await start('google', 'forged', returnTo)).finish();
  assert.equal(forged.headers.get('location'), `${returnTo}&signin_error=1`);
  assert.deepEqual(forged.headers.getSetCookie(), []);
});
