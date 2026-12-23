import 'dotenv/config';
import { readFile, writeFile } from 'node:fs/promises';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

export async function credentials(file?: string) {
  const data = file ? JSON.parse(await readFile(file,'utf8')) : {};
  // An explicitly selected identity must never be silently replaced by a
  // different token inherited from the terminal environment.
  const token = file ? data.adminToken ?? data.accessToken ?? data.token : process.env.ZAMYSEL_TOKEN;
  if (typeof token !== 'string' || !/^zam_[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('Set a valid ZAMYSEL_TOKEN or --credentials <secret.json>');
  return {token:token as string,projectId:data.projectId as string|undefined};
}
export async function connect(token: string, url = process.env.MCP_URL ?? 'http://127.0.0.1:3000/mcp') {
  const client = new Client({name:'zamysel-cli',version:'1.0.0'});
  await client.connect(new StreamableHTTPClientTransport(new URL(url),{requestInit:{headers:{Authorization:`Bearer ${token}`}}}));
  return client;
}
export async function call(client: Client, name: string, args: Record<string,unknown>) {
  const result = await client.callTool({name,arguments:args});
  const data = result.structuredContent ?? JSON.parse((result.content as {type:string;text:string}[]).find(x=>x.type==='text')!.text);
  if (result.isError) throw new Error(JSON.stringify(data));
  return data as any;
}
export async function saveSecret(file: string, data: unknown) {
  await writeFile(file,JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx'});
}
