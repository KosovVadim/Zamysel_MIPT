import { parseArgs } from 'node:util';
import { createReadStream } from 'node:fs';
import { stat, open, unlink } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { credentials,connect,call } from './client-lib.js';
const {values,positionals} = parseArgs({allowPositionals:true,options:{
  credentials:{type:'string'},project:{type:'string'},path:{type:'string'},file:{type:'string'},
  version:{type:'string'},mime:{type:'string',default:'application/pdf'},
}});
async function main() {
  const {token,projectId:credentialProject} = await credentials(values.credentials);
  const projectId = values.project ?? credentialProject;
  if (!projectId || !values.path || !values.file) throw new Error('Нужны --project <id> (или projectId в credentials), --path files/name, --file local-path.');
  const client = await connect(token);
  try {
    if (positionals[0] === 'upload') {
      const {size} = await stat(values.file);
      const upload = await call(client,'attachment',{projectId,action:'begin_upload',path:values.path,size,mime:values.mime,expectedVersion:Number(values.version ?? 0)});
      const sent = await fetch(upload.url,{method:'PUT',headers:{Authorization:`Bearer ${token}`,'Content-Type':values.mime!,'Content-Length':String(size)},
        body:Readable.toWeb(createReadStream(values.file)),duplex:'half',redirect:'error'} as RequestInit);
      if (!sent.ok) throw new Error(`Upload HTTP ${sent.status}`);
      console.log(JSON.stringify(await call(client,'attachment',{projectId,action:'commit',ticket:upload.ticket}),null,2));
    } else if (positionals[0] === 'download') {
      const read = await call(client,'attachment',{projectId,action:'read',path:values.path});
      const got = await fetch(read.url,{headers:{Authorization:`Bearer ${token}`},redirect:'error'});
      if (!got.ok || !got.body) throw new Error(`Download HTTP ${got.status}`);
      const output = await open(values.file,'wx',0o600);
      try { await pipeline(Readable.fromWeb(got.body as any),output.createWriteStream()); }
      catch (e) { await unlink(values.file); throw e; }
      console.log(`Сохранено ${read.size} байт в ${values.file}`);
    } else throw new Error('Использование: npm run transfer -- upload|download --credentials secret.json --path files/case.pdf --file ./case.pdf');
  } finally { await client.close(); }
}
main().catch(e=>{console.error(e instanceof Error ? e.message : 'Ошибка передачи');process.exitCode=1;});
