import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createApp } from './app.ts';
import { openDatabase } from './db.ts';
import { localEmbedder, nanoEmbedder } from './embeddings.ts';
import { socialProviders, type SocialSignInConfig } from './social-sign-in.ts';

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const mode = env.ZAMYSEL_MODE || 'local';
  if (!['local', 'demo', 'production'].includes(mode)) throw new Error('ZAMYSEL_MODE: local, demo или production');
  const port = Number(env.PORT || 3000), publicUrl = env.PUBLIC_URL || `http://localhost:${port}`, dataDir = resolve(env.DATA_DIR || '.local');
  if (mode === 'production') {
    for (const key of ['DATABASE_URL', 'APP_SECRET', 'PUBLIC_URL', 'FILES_DIR']) if (!env[key]) throw new Error(`Для production задайте ${key}`);
    if (!publicUrl.startsWith('https://')) throw new Error('PUBLIC_URL в production должен начинаться с https://');
    if (env.APP_SECRET!.length < 32) throw new Error('APP_SECRET должен быть не короче 32 символов');
  }
  const socialSignIn: SocialSignInConfig = {};
  for (const provider of socialProviders) {
    const prefix = `AUTH_${provider.toUpperCase()}`;
    const clientId = env[`${prefix}_CLIENT_ID`]?.trim(), clientSecret = env[`${prefix}_CLIENT_SECRET`]?.trim();
    if (clientId && clientSecret) socialSignIn[provider] = { clientId, clientSecret };
  }
  return { mode, port, publicUrl, dataDir, host: env.HOST || '127.0.0.1', databaseUrl: env.DATABASE_URL || undefined, secret: env.APP_SECRET || undefined, socialSignIn,
    filesDir: resolve(env.FILES_DIR || join(dataDir, 'files')), modelsDir: resolve(env.MODELS_DIR || '.models'), embeddings: env.EMBEDDINGS || 'local' };
}
export async function createRuntime(config = readConfig(), log?: (e: Record<string, unknown>) => void) {
  let secret = config.secret;
  if (!secret) { // локальный ключ создаётся один раз и лежит рядом с локальной базой
    await mkdir(config.dataDir, { recursive: true, mode: 0o700 });
    const file = join(config.dataDir, 'secret');
    await writeFile(file, randomBytes(32).toString('base64url'), { flag: 'wx', mode: 0o600 }).catch(e => { if (e.code !== 'EEXIST') throw e; });
    secret = await readFile(file, 'utf8');
  }
  // Причина видна в /ready: на стенде без доступа к журналам иначе не понять, почему ищет только по словам.
  let searchOff = config.embeddings === 'off' ? 'EMBEDDINGS=off' : undefined;
  const embedder = searchOff ? null : await (config.embeddings === 'nano' ? nanoEmbedder() : localEmbedder(config.modelsDir)).catch(e => { console.error(`Поиск по смыслу выключен: ${(e as Error).message}`); searchOff = 'модель не загрузилась'; return null; });
  const db = await openDatabase({ url: config.databaseUrl, dataDir: config.dataDir });
  const app = await createApp({ db, publicUrl: config.publicUrl, secret, filesDir: config.filesDir, embedder, searchOff, log, proxied: config.mode === 'production', socialSignIn: config.socialSignIn });
  return { app, db, config, close: async () => { await app.files.stop(); await db.close(); } };
}
