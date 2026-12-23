import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { openDatabase, migrate } from '../src/db.js';
import { issueWebLogin, issueProjectAccess } from '../src/web.js';
import { Service } from '../src/service.js';
import { LocalBlobs } from '../src/storage.js';
import { hashToken, newToken } from '../src/domain.js';
import { createRuntime } from '../src/runtime.js';

const command = process.argv[2];
const mode = process.env.ZAMYSEL_MODE ?? 'local';
const dir = resolve(process.env.LOCAL_DATA_DIR ?? '.local');
async function main() {
  if (command === 'cleanup') {
    const runtime = await createRuntime();
    try {
      const expired = await runtime.db.query<{id:string;object_key:string;committed:boolean}>(
        "select id,object_key,committed from z_transfers where expires_at < now() and direction='upload'");
      let count = 0;
      for (const t of expired) {
        const [live] = await runtime.db.query('select path from z_files where object_key=$1 and not deleted',[t.object_key]);
        if (!live) await runtime.service.blobs.remove(t.object_key);
        await runtime.db.query('delete from z_transfers where id=$1',[t.id]);
        count++;
      }
      await runtime.db.query("delete from z_transfers where expires_at<now() and direction='download'");
      // Tombstone/replacement cleanup is retried by scanning storage separately
      // if the immediate best-effort deletion failed (see README).
      console.log(`Очищено истёкших загрузок: ${count}`);
    } finally { await runtime.db.close(); }
    return;
  }
  const db = await openDatabase(mode,dir);
  try {
    if (command === 'project-access') {
      const project=process.argv[3], output=process.argv[4] ?? '.local/project-access.json';
      if(!project)throw new Error('Нужен projectId.');
      await mkdir(dirname(resolve(output)),{recursive:true,mode:0o700});
      // Reserve the file before issuing credentials.
      await writeFile(output,'',{flag:'wx',mode:0o600});
      const result=await issueProjectAccess(new Service(db,new LocalBlobs(''),''),project);
      await writeFile(output,JSON.stringify(result,null,2)+'\n',{mode:0o600});
      console.log('MCP-доступ сохранён в '+output+' (0600).');
    } else if (command === 'web-login') {
      const id=process.argv[3], output=process.argv[4] ?? '.local/web-login.json';
      if(!id)throw new Error('Нужен credentialId.');
      const result=await issueWebLogin(new Service(db,new LocalBlobs(''),''),id);
      await mkdir(dirname(resolve(output)),{recursive:true,mode:0o700});
      await writeFile(output,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
      console.log('Одноразовый код сохранён в '+output+' (0600).');
    } else if (command === 'migrate') {
      await migrate(db,mode); console.log('Миграции применены.');
    } else if (command === 'bootstrap') {
      const output = resolve(process.argv[3] ?? `${dir}/bootstrap.json`);
      const token = newToken(), id = randomUUID();
      await mkdir(dirname(output),{recursive:true,mode:0o700});
      // Exclusive creation: never overwrite the only copy of an existing secret.
      await writeFile(output,JSON.stringify({id,token},null,2)+'\n',{mode:0o600,flag:'wx'});
      try {
        await db.query("insert into z_credentials(id,name,role,token_hash) values($1,'Оператор','bootstrap',$2)",[id,hashToken(token)]);
      } catch (e) {
        const { unlink } = await import('node:fs/promises'); await unlink(output); throw e;
      }
      console.log(`Bootstrap-доступ сохранён в ${output} (0600). Токен не выведен.`);
    } else if (command === 'revoke') {
      const id = process.argv[3];
      if (!id || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('Нужен UUID учётных данных.');
      // Operator recovery is deliberately CLI-only, requires direct DB access.
      await db.transaction(async tx => {
        const [c] = await tx.query<{project_id:string|null}>('select project_id from z_credentials where id=$1',[id]);
        if (!c) throw new Error('Учётные данные не найдены.');
        if (c.project_id) await tx.query('select id from z_projects where id=$1 for update',[c.project_id]);
        await tx.query('update z_credentials set revoked=true where id=$1',[id]);
      });
      console.log('Доступ отозван.');
    } else throw new Error('Использование: npm run admin -- migrate|bootstrap [secret.json]|revoke <id>|cleanup|web-login <credentialId> [secret.json]|project-access <projectId> [secret.json]');
  } finally { await db.close(); }
}
main().catch(() => { console.error('Операция не выполнена. Проверьте команду, конфигурацию БД и доступность файла; секреты не выводятся.'); process.exitCode=1; });

