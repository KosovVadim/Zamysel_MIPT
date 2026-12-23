import 'dotenv/config';
import { resolve } from 'node:path';
import { openDatabase } from './db.js';
import { LocalBlobs, SupabaseBlobs } from './storage.js';
import { Service } from './service.js';
import { createApp } from './app.js';
import { deploymentConfiguration } from './config.js';

export async function createRuntime() {
  const {mode,publicUrl,supabaseUrl,fileGatewayUrl,origins,configured} = deploymentConfiguration();
  if (!configured) throw new Error('Runtime configuration is incomplete or invalid');
  const dataDir = resolve(process.env.LOCAL_DATA_DIR ?? '.local');
  const required = (name: string) => { const v = process.env[name]; if (!v) throw new Error(`${name} is required`); return v; };
  const blobs = mode === 'local' ? new LocalBlobs(resolve(dataDir,'objects')) : new SupabaseBlobs(supabaseUrl,required('SUPABASE_SERVICE_ROLE_KEY'));
  const gatewayUrl = mode === 'local' ? `${publicUrl}/files` : fileGatewayUrl;
  if (mode === 'production' && !gatewayUrl.startsWith('https://')) throw new Error('File gateway must use HTTPS');
  const db = await openDatabase(mode,dataDir);
  const service = new Service(db,blobs,gatewayUrl,`${new URL(publicUrl).origin}/mcp`);
  return { db, service, fetch:createApp(service,publicUrl,mode === 'local',origins) };
}

