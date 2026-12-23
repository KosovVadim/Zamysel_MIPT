import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Client} from 'pg';
import {databaseConnectionString,databaseTlsOptions} from '../src/database-connection.js';
const ref='jdhxysmxfucamlrwqwst';
test('Vercel direct connection uses the confirmed IPv4 pooler and preserves encoded credentials',()=>{
 const password='p@ss:/?#% test';
 const input=`postgresql://postgres:${encodeURIComponent(password)}@db.${ref}.supabase.co:5432/postgres?sslmode=require&application_name=zamysel`;
 const output=databaseConnectionString(input,{VERCEL:'1'});
 const config=(new Client({connectionString:output}) as any).connectionParameters;
 assert.equal(config.host,'aws-1-eu-west-1.pooler.supabase.com');assert.equal(config.port,6543);
 assert.equal(config.user,'postgres.'+ref);assert.equal(config.password,password);assert.equal(config.database,'postgres');
 assert.equal(new URL(output).searchParams.get('application_name'),'zamysel');
 assert.equal(new URL(output).searchParams.has('sslmode'),false);
});
test('local operator, existing pooler and unrelated databases retain their endpoints',()=>{
 const direct=`postgresql://postgres:secret@db.${ref}.supabase.co:5432/postgres`;
 assert.equal(new URL(databaseConnectionString(direct,{})).hostname,`db.${ref}.supabase.co`);
 for(const input of ['postgresql://postgres:secret@db.other.supabase.co:5432/postgres',`postgresql://postgres.${ref}:secret@aws-1-eu-west-1.pooler.supabase.com:6543/postgres`])assert.equal(databaseConnectionString(input,{VERCEL:'1'}),input);
});

test('Supabase CA is trusted without disabling certificate or hostname validation',()=>{
 const options=databaseTlsOptions('postgresql://postgres:secret@aws-1-eu-west-1.pooler.supabase.com:6543/postgres');
 assert.equal(options.rejectUnauthorized,true);assert.ok(options.ca?.some(cert=>cert.includes('BEGIN CERTIFICATE')));
 const other=databaseTlsOptions('postgresql://postgres:secret@example.com:5432/postgres');assert.equal(other.rejectUnauthorized,true);assert.equal(other.ca,undefined);
});
