import { rootCertificates } from 'node:tls';
import { SUPABASE_ROOT_CA } from './supabase-ca.js';
// This installation's public routing metadata; the password remains in env.
const projectRef = 'jdhxysmxfucamlrwqwst';
const poolerHost = 'aws-1-eu-west-1.pooler.supabase.com';

export function databaseConnectionString(value:string,env:NodeJS.ProcessEnv=process.env):string {
  const url=new URL(value);
  // Vercel cannot reach this project's IPv6-only direct endpoint. Rewrite only
  // the known installation, only on Vercel; explicit pooler/other DBs stay intact.
  if(env.VERCEL && url.hostname===`db.${projectRef}.supabase.co`
    && !['host','port','user'].some(key=>url.searchParams.has(key))) {
    url.hostname=poolerHost;
    url.port='6543';
    const user=decodeURIComponent(url.username);
    if(!user.endsWith(`.${projectRef}`))url.username=`${user}.${projectRef}`;
  }
  // Keep TLS verification controlled by the server, not URL sslmode overrides.
  for(const key of ['sslmode','sslcert','sslkey','sslrootcert','ssl'])url.searchParams.delete(key);
  return url.toString();
}

export function databaseTlsOptions(connectionString:string) {
  const url=new URL(connectionString);
  const host=url.searchParams.get('host') ?? url.hostname;
  const isSupabase=host.endsWith('.pooler.supabase.com') || /^db\.[a-z0-9]+\.supabase\.co$/.test(host);
  return isSupabase ? {rejectUnauthorized:true,ca:[...rootCertificates,SUPABASE_ROOT_CA]} : {rejectUnauthorized:true};
}
