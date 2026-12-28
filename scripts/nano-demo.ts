// Bootstrap an isolated, local-only installation. No production credentials are used.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Access, sha, type Ctx } from '../src/access.ts';
import { migrate, openDatabase } from '../src/db.ts';
import { Graph } from '../src/graph.ts';
import { operation } from '../src/contract.ts';

const dir = process.env.DATA_DIR;
if (!dir || process.env.DATABASE_URL || process.env.ZAMYSEL_MODE !== 'demo')
  throw Error('Для примера нужны ZAMYSEL_MODE=demo и отдельная DATA_DIR без DATABASE_URL.');
process.umask(0o077);
await mkdir(dir, {recursive:true, mode:0o700});
const local = (file:string) => join(dir, file);
const secret = () => randomBytes(32).toString('base64url');
const fresh = async (file:string, value:string) => writeFile(local(file), value, {flag:'wx',mode:0o600})
  .catch(error => { if (error.code !== 'EEXIST') throw error; });
const origin = 'http://127.0.0.1:18320';
const db = await openDatabase({dataDir:dir});
try {
  await migrate(db);
  await fresh('secret',secret());
  const access = new Access(db,origin,await readFile(local('secret'),'utf8'));
  const graph = new Graph(db);
  await fresh('credentials.json', JSON.stringify({owner:secret(),worker:secret(),guest:secret()}));
  const passwords = JSON.parse(await readFile(local('credentials.json'),'utf8'));
  async function person(login:string,name:string,password:string):Promise<Ctx> {
    const [existing] = await db.query('select id from users where login=$1',[login]);
    const user = existing ? await access.login(login,password) : await access.createUser({login,name,password});
    return {userId:user.id,channel:'web'};
  }
  const owner = await person('studio.demo','Анна · Редакция',passwords.owner);
  const worker = await person('nano.demo','Инфобот · Nano',passwords.worker);
  const {id} = await access.createProject(owner,{requestId:'media-v1',name:'Медиатека · Физтех',icon:'12',
    description:'Готовим серию из 13 лекций. Проверяем права, согласуем публикацию и рассчитываем объём архива.'});
  const [member] = await db.query('select id from memberships where project_id=$1 and user_id=$2',[id,worker.userId]);
  if(!member) {
    const invite = await access.invite(owner,id,'invite-nano-v1');
    await access.acceptInvite(worker,new URL(invite.url).hash.slice('#invite='.length));
  }
  await fresh('editor-password',secret());
  const editorPassword = await readFile(local('editor-password'),'utf8');
  const editor = await person('editor.demo','Редактор · Nano',editorPassword);
  const [joined] = await db.query('select id from memberships where project_id=$1 and user_id=$2',[id,editor.userId]);
  if(!joined) {
    const invite = await access.invite(owner,id,'invite-editor-v1');
    await access.acceptInvite(editor,new URL(invite.url).hash.slice('#invite='.length));
  }
  const {node,editorId} = await graph.atomic(owner,id,async once=>{
    const create = async (key:string,type:string,title:string,fields:object,links:object[]=[]) =>
      (await once(operation.parse({op:'create',requestId:'studio-'+key,object:{type,title,fields,links}}))).objectId;
    const note = (key:string,title:string,body:string)=>create(key,'note',title,{body});
    const context = (toId:string)=>({relation:'context',toId});
    const about = (toId:string)=>({relation:'about',toId});
    const media = await note('record','Профиль видеозаписи','Каждая лекция длится 90 минут. Один час записи занимает 3 ГБ.');
    const backup = await note('backup','Резервная копия','Инженер Лев создаёт резервную копию каждую пятницу в 19:00. Первого числа каждого месяца инженер Лев проверяет восстановление одной записи.');
    const publish = await note('publish','Публикация лекций','Редактор Анна проверяет монтаж. До публикации координатор Илья получает письменное согласие лектора. После согласования Илья публикует запись.');
    const poster = await note('poster','Оформление афиши','Для афиши редактор готовит горизонтальную обложку 1920 × 1080 пикселей. На обложке указывает имя лектора и тему выступления.');
    const rules = await create('reserve','shared_context','Политика архива',{body:'Для хранения видеозаписей добавляем резерв 20% к общему объёму. Округляем итог до целого числа ГБ вверх.'},[context(media)]);
    const nodeId = await create('nano','node','Nano · SSH',{agent:'Инфобот',model:'Qwen2.5 · 1.5B',
      purpose:'Поиск по медиатеке и индексация заметок из чата',tools:['SQLite','multilingual-e5-small','llama.cpp'],
      keywords:['Инфобот · RAG','Инфобот · Индексация'],
      instructions:'Сверяй факты с актуальной версией регламента. При нехватке данных запрашивай уточнение.',
      memory:'Рабочая серия — 13 лекций. Ответственный за выпуск — Илья. Для расчёта архива нужна политика резерва.'},
      [context(media),context(poster)]);
    await create('review','task','Проверить монтаж и согласия лекторов',{status:'doing',description:'Сопоставить список лекций с разрешениями на публикацию.'},[about(publish),about(poster)]);
    await create('prepare','task','Подготовить к публикации 13 лекций',{description:'Согласовать объём хранилища и проверить расписание копирования.'},[about(media),about(rules),about(backup)]);
    await create('editor','node_template','Редактор',{purpose:'Проверяет материалы перед публикацией',keywords:['афиша','монтаж'],tools:['Проверка фактов']});
    const editorId = await create('editor-node','node','Редактор · Nano',{
      agent:'Локальный исполнитель', model:'chat.gguf', purpose:'Краткие ответы по оформлению афиш',
      memory:'Сохраняй единицы измерения.',keywords:['афиша','афиши','обложка'],tools:['Текстовый ответ']
    },[context(poster)]);
    const task = await create('editor-test','task','Размер обложки для афиши',{
      description:'Какой размер обложки должен подготовить редактор? Ответь одной фразой.'
    },[about(poster)]);
    await once({op:'dispatch',requestId:'studio-editor-assign',objectId:task,baseVersion:1,nodeId:'auto'});
    return {node:nodeId,editorId};
  });
  await fresh('account.json',JSON.stringify({login:'nano.demo',password:passwords.worker,id,node,url:origin}));
  await fresh('link',origin+'/infobot.html#'+passwords.guest);
  await fresh('owner.json',JSON.stringify({login:'studio.demo',password:passwords.owner},null,2));
  await fresh('editor.env',[
    'PUBLIC_URL='+origin,'WORKER_PROJECT='+id,'WORKER_NODE='+editorId,'WORKER_LOGIN=editor.demo',
    'WORKER_PASSWORD='+editorPassword,'WORKER_MODEL_URL=http://127.0.0.1:18311/v1/chat/completions',
    'WORKER_MODEL=chat.gguf','WORKER_FORMAT=brief','WORKER_CONTEXT_CHARS=8000',''
  ].join('\n'));
  await fresh('server.env',[
    'ZAMYSEL_MODE=demo','PORT=18320','HOST=127.0.0.1','PUBLIC_URL='+origin,
    'EMBEDDINGS=nano','INFOBOT_PROJECT_ID='+id,'INFOBOT_NODE_ID='+node,
    'INFOBOT_GUEST_HASH='+sha(passwords.guest),''
  ].join('\n'));
  console.log('Готово. Проект '+id+' · нода '+node);
} finally { await db.close(); }
