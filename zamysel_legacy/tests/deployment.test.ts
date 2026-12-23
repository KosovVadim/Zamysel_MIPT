import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDeploymentHandler } from '../src/deployment.js';
import { deploymentConfiguration } from '../src/config.js';

const env = {VERCEL:'1',VERCEL_URL:'zamysel-preview.vercel.app',VERCEL_PROJECT_PRODUCTION_URL:'zamysel.vercel.app',ZAMYSEL_MODE:'production'};
const configured = {...env,DATABASE_URL:'postgresql://user:private-password@db.example/postgres',
  SUPABASE_URL:'https://project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'private-service-key',
  FILE_GATEWAY_URL:'https://project.supabase.co/functions/v1/zamysel-files'};

test('cloud liveness works without Supabase and does not initialize a database',async()=>{
  let starts=0;
  const handle=createDeploymentHandler(async()=>{starts++;throw new Error('Must not initialize');},env);
  for(const path of ['/health']) {
    const response=await handle(new Request(`https://zamysel.vercel.app${path}`));
    assert.equal(response.status,200);
    const body=await response.json();assert.equal(body.state,'setup_required');assert.equal(body.configured,false);
    assert.equal(body.mcp,'https://zamysel.vercel.app/mcp');assert.ok(body.missing.includes('DATABASE_URL'));
  }
  assert.equal(starts,0);
});
test('readiness and MCP fail closed with a useful setup result until Supabase is configured',async()=>{
  const handle=createDeploymentHandler(async()=>{throw new Error('Must not initialize');},env);
  for(const path of ['/mcp','/ready']) {
    const response=await handle(new Request(`https://zamysel.vercel.app${path}`,{method:path==='/mcp'?'POST':'GET'}));
    assert.equal(response.status,503);assert.equal((await response.json()).error,'SETUP_REQUIRED');
  }
});
test('installed Supabase URLs require only private credentials, and overrides remain effective',()=>{
  const defaults=deploymentConfiguration(env);
  assert.deepEqual(defaults.missing,['DATABASE_URL','SUPABASE_SERVICE_ROLE_KEY']);
  assert.equal(defaults.supabaseUrl,'https://jdhxysmxfucamlrwqwst.supabase.co');
  assert.equal(defaults.fileGatewayUrl,`${defaults.supabaseUrl}/functions/v1/zamysel-files`);
  const overridden=deploymentConfiguration({...env,SUPABASE_URL:'https://other.supabase.co'});
  assert.equal(overridden.fileGatewayUrl,'https://other.supabase.co/functions/v1/zamysel-files');
});
test('trusted Vercel preview origin works while arbitrary hosts and browser origins are rejected',async()=>{
  const handle=createDeploymentHandler(async()=>{throw new Error('Must not initialize');},env);
  assert.equal((await handle(new Request('https://zamysel-preview.vercel.app/health'))).status,200);
  assert.equal((await handle(new Request('https://evil.example/health'))).status,403);
  assert.equal((await handle(new Request('https://zamysel.vercel.app/health',{headers:{Origin:'https://evil.example'}}))).status,403);
});
test('health metadata never contains configured secrets and does not claim database readiness',async()=>{
  const handle=createDeploymentHandler(async()=>{throw new Error('Must not initialize');},configured);
  const response=await handle(new Request('https://zamysel.vercel.app/health'));
  const body=await response.text();assert.ok(!body.includes('private-password'));assert.ok(!body.includes('private-service-key'));
  assert.equal(JSON.parse(body).state,'configured');assert.equal(JSON.parse(body).databaseReady,undefined);
});
test('malformed production configuration and serverless local persistence are rejected',()=>{
  assert.equal(deploymentConfiguration({...configured,DATABASE_URL:'https://wrong.example'}).configured,false);
  assert.ok(deploymentConfiguration({...configured,PUBLIC_URL:'http://example.com'}).invalid.includes('PUBLIC_URL'));
  assert.ok(deploymentConfiguration({...env,ZAMYSEL_MODE:'local'}).invalid.includes('ZAMYSEL_MODE'));
});
test('an accidentally secret-bearing invalid public URL is never echoed in health metadata',async()=>{
  const handle=createDeploymentHandler(async()=>{throw new Error('Must not initialize');},{...env,PUBLIC_URL:'https://user:accidental-secret@host.example'});
  const response=await handle(new Request('https://zamysel.vercel.app/health'));
  const body=await response.text();assert.ok(!body.includes('accidental-secret'));assert.ok(JSON.parse(body).invalid.includes('PUBLIC_URL'));
});
test('diagnostic routes reject writes and unknown routes stay unavailable',async()=>{
  const handle=createDeploymentHandler(async()=>{throw new Error('Must not initialize');},env);
  assert.equal((await handle(new Request('https://zamysel.vercel.app/health',{method:'POST'}))).status,405);
  assert.equal((await handle(new Request('https://zamysel.vercel.app/unknown'))).status,404);
});

test('readiness classifies database failures without exposing driver messages or credentials',async()=>{
  const cases = [
    ['28P01','DATABASE_AUTH_FAILED'],
    ['SELF_SIGNED_CERT_IN_CHAIN','DATABASE_TLS_FAILED'],
    ['ENOTFOUND','DATABASE_DNS_FAILED'],
    ['42P01','DATABASE_SCHEMA_MISSING'],
    ['42501','DATABASE_PERMISSION_DENIED'],
    ['secret-driver-code','UNKNOWN_DEPENDENCY_ERROR'],
  ];
  const logs: unknown[][] = [];
  const original = console.error;
  console.error = (...args:unknown[]) => { logs.push(args); };
  try {
    for (const [code,reason] of cases) {
      const handle = createDeploymentHandler(async()=>({
        db: { query: async()=>{throw Object.assign(new Error(configured.DATABASE_URL),{code});},
          transaction: async()=>{throw new Error('unused');}, close: async()=>{} },
        fetch: async()=>new Response(),
      }),configured);
      const response = await handle(new Request('https://zamysel.vercel.app/ready'));
      assert.equal(response.status,503);
      const body = await response.json();
      assert.equal(body.reason,reason);
      assert.equal(body.stage,'database');
      assert.ok(!JSON.stringify(body).includes('private-password'));
    }
    const serialized = JSON.stringify(logs);
    assert.ok(!serialized.includes('private-password'));
    assert.ok(!serialized.includes('secret-driver-code'));
  } finally { console.error = original; }
});


test('IPv6-only Supabase endpoint is distinguished from an invalid hostname',async()=>{
 const handle=createDeploymentHandler(async()=>({db:{
   query:async()=>{throw Object.assign(new Error('sensitive driver text'),{code:'ENOTFOUND'});},
   transaction:async()=>{throw new Error('unused');}, close:async()=>{},
   diagnostics:async()=>({endpoint:'supabase-direct',ipv4:false,ipv6:true}),
 },fetch:async()=>new Response()}),configured);
 const response=await handle(new Request('https://zamysel.vercel.app/ready'));
 const data=await response.json();assert.equal(data.reason,'DATABASE_IPV6_ONLY');
 assert.deepEqual(data.connection,{endpoint:'supabase-direct',ipv4:false,ipv6:true});
 assert.ok(!JSON.stringify(data).includes('sensitive'));
});
