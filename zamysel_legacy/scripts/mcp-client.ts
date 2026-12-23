import { parseArgs } from 'node:util';
import { access } from 'node:fs/promises';
import { credentials,connect,call,saveSecret } from './client-lib.js';
const {values,positionals} = parseArgs({allowPositionals:true,options:{credentials:{type:'string'},out:{type:'string'}}});
async function main() {
  const {token} = await credentials(values.credentials);
  const client = await connect(token);
  try {
    const [name,args='{}'] = positionals;
    const parsed = JSON.parse(args);
    if (!values.out && (name === 'project_create' || (name === 'members' && parsed.action === 'add'))) {
      throw new Error('Для выдачи доступа обязателен --out <новый secret.json>; операция не отправлена.');
    }
    if (values.out) {
      const exists=await access(values.out).then(()=>true,(e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return false;throw e;});
      if (exists) throw new Error('Выходной файл уже существует; операция не отправлена. Укажите новый --out.');
    }
    const data = name === 'tools' ? await client.listTools() : await call(client,name,parsed);
    if (values.out) { await saveSecret(values.out,data); console.log(`Результат сохранён: ${values.out} (0600).`); }
    else if (data.adminToken || data.accessToken || data.token) throw new Error('Результат содержит секрет. Повторите команду с --out <новый secret.json>.');
    else console.log(JSON.stringify(data,null,2));
  } finally { await client.close(); }
}
main().catch(e => { console.error(e instanceof Error ? e.message : 'Ошибка клиента'); process.exitCode=1; });
