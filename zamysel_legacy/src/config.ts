export const SUPABASE_KEYS = ['DATABASE_URL','SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY','FILE_GATEWAY_URL'] as const;

/** Safe to expose names/state, never values, to an operational health request. */
export function deploymentConfiguration(env: NodeJS.ProcessEnv = process.env) {
  const mode = env.ZAMYSEL_MODE ?? (env.VERCEL ? 'production' : 'local');
  const publicUrl = env.PUBLIC_URL ?? (env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`
    : env.VERCEL_URL ? `https://${env.VERCEL_URL}` : 'http://127.0.0.1:3000');
  const missing: string[] = [];
  const invalid: string[] = [];
  const supabaseUrl = env.SUPABASE_URL?.trim() || DEFAULT_SUPABASE_URL;
  const fileGatewayUrl = env.FILE_GATEWAY_URL?.trim() || `${supabaseUrl}/functions/v1/zamysel-files`;
  const effective: NodeJS.ProcessEnv = {...env,SUPABASE_URL:supabaseUrl,FILE_GATEWAY_URL:fileGatewayUrl};
  if (!['local','production'].includes(mode) || (env.VERCEL && mode !== 'production')) invalid.push('ZAMYSEL_MODE');
  if (mode === 'production') {
    for (const key of SUPABASE_KEYS) if (!effective[key]?.trim()) missing.push(key);
  }
  try {
    const url = new URL(publicUrl);
    if ((mode === 'production' && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw 0;
  } catch { invalid.push('PUBLIC_URL'); }
  for (const key of ['SUPABASE_URL','FILE_GATEWAY_URL'] as const) {
    if (mode !== 'production') continue;
    try { const url = new URL(effective[key]!); if (url.protocol !== 'https:' || url.username || url.password) throw 0; }
    catch { invalid.push(key); }
  }
  if (mode === 'production' && env.DATABASE_URL) {
    try { if (!['postgres:','postgresql:'].includes(new URL(env.DATABASE_URL).protocol)) throw 0; }
    catch { invalid.push('DATABASE_URL'); }
  }
  const origins = new Set<string>();
  if (!invalid.includes('PUBLIC_URL')) origins.add(new URL(publicUrl).origin);
  // These are trusted platform variables, never an arbitrary forwarded Host.
  if (env.VERCEL) for (const hostname of [env.VERCEL_URL,env.VERCEL_PROJECT_PRODUCTION_URL]) {
    if (hostname && /^[a-zA-Z0-9.-]+$/.test(hostname)) origins.add(`https://${hostname}`);
  }
  return {mode,publicUrl,supabaseUrl,fileGatewayUrl,origins:[...origins],missing,invalid,configured:missing.length === 0 && invalid.length === 0};
}
import { DEFAULT_SUPABASE_URL } from './installation.js';
