import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

const {createMemory} = await import(new URL('../tools/nano/rag.mjs',import.meta.url).href);
const note = (id: string, body: string, version=1, title=id)=>({id,body,version,title});
const posters = note('Афиша','Для афиши используем синий фон и белый логотип.');
const profile = note('Профиль','Для лекций используем 1080p. Один час записи занимает 3 ГБ. Продолжительность одной лекции 90 минут.');
const reserve = note('Политика архива','После копирования оставляем резерв 20% сверх объёма записей. Ёмкость округляем вверх до целого ГБ.');

type Message = {role:string;content:string};
function fixture(t: TestContext) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const calls={inputs:[] as string[], prompts:[] as Message[][], reply:'1', invalid:false};
  const request=async(port:number,path:string,{input,messages}:{input:string;messages:Message[]})=>{
    if(path==='embeddings') {
      assert.equal(port,18312);
      assert.ok(Buffer.byteLength(input)<=1024);
      calls.inputs.push(input);
      const vector=Array(384).fill(0);
      if(!calls.invalid) {
        const topic=[/афиш|плакат/iu,/монтаж/iu,/публикац/iu,/восстанов/iu,/зебр/iu].findIndex(x=>x.test(input));
        vector[topic===-1?5:topic]=2;
      }
      return {data:[{embedding:vector}]};
    }
    assert.equal(port,18311);
    assert.equal(path,'chat/completions');
    assert.ok(messages.reduce((n,m)=>n+Buffer.byteLength(m.content),0)<=1850);
    calls.prompts.push(messages);
    return {choices:[{message:{content:calls.reply}}]};
  };
  const memory=createMemory(db,request);
  const ask=async(id:string,question:string,docs:ReturnType<typeof note>[],focused=false,options?:object)=>
    JSON.parse(await memory.answer(id,question,docs,focused,options));
  return {db,calls,ask,indexNote:memory.indexNote};
}

test('Nano · индексация подтверждает запись в SQLite, восстанавливает повреждённый вектор и обновляет одну заметку',async t=>{
  const {db,calls,indexNote}=fixture(t);
  const rows=()=>db.prepare('SELECT source, version, json_array_length(vector) AS n FROM chunks ORDER BY source').all();
  await indexNote(posters);
  const long=note('Видео','Вступление. '.repeat(41)+'Вторая часть. '.repeat(33));
  const progress:number[]=[];
  const job=JSON.parse(await indexNote(long,(n:number,total:number)=>{
    assert.ok(n<total);
    assert.equal(rows().length,n+1);
    progress.push(n);
  }));
  assert.deepEqual(progress,[1,2]);
  assert.equal(job.completed,3);
  assert.equal(job.total,3);
  assert.equal(job.dimensions,384);
  assert.equal(rows().length,4);
  await indexNote(long);
  assert.equal(calls.inputs.length,4);
  db.prepare("UPDATE chunks SET vector='bad' WHERE source=?").run(posters.id);
  await indexNote(posters);
  assert.equal(calls.inputs.length,5);
  calls.invalid=true;
  await assert.rejects(indexNote(note('Видео','Новая версия.',2)),/E5 vector/);
  assert.equal(rows().length,4);
  calls.invalid=false;
  await indexNote(note('Видео','Новая версия.',2));
  assert.deepEqual(rows().map(r=>[r.source,r.version,r.n]),[['Афиша',1,384],['Видео',2,384]]);
});

test('Nano · для повтора задачи нужны те же вопрос, режим, материалы и версии',async t=>{
  const {db,calls,ask}=fixture(t);
  const old=note('Видео','Монтаж проверяет Катя.');
  const question='Кто проверяет монтаж?';
  const first=await ask('a',question,[posters,old]);
  assert.equal(first.answer,'Монтаж проверяет Катя. [1]');
  assert.equal(first.sources[0].part,1);
  assert.equal(first.sources[0].cosine,1);
  assert.equal(first.chars,old.body.length);
  const n=calls.inputs.length;
  assert.deepEqual(await ask('a',question,[posters,old]),first);
  assert.equal(calls.inputs.length,n);
  const now=note('Видео','Монтаж проверяет Анна.',2);
  const next=await ask('a',question,[now],true);
  assert.match(next.answer,/Анна/);
  assert.equal(next.sources[0].version,2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM chunks').get()?.n,2);
  await ask('a','Кто отвечает за монтаж?',[now],true);
  assert.equal(calls.prompts.length,3);
  await ask('a','Кто отвечает за монтаж?',[now]);
  assert.equal(calls.prompts.length,4);
  assert.equal(db.prepare('SELECT count(*) AS n FROM chunks').get()?.n,1);
  assert.equal(db.prepare('SELECT source FROM chunks').get()?.source,'Видео');
});

test('Nano · одинаковые фрагменты считаются один раз, очистка кэша сохраняет всю последнюю партию',async t=>{
  const {db,indexNote}=fixture(t);
  const first=JSON.parse(await indexNote(note('Серия','А'.repeat(1040))));
  assert.equal(first.total,1);
  db.exec("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<2047) INSERT INTO chunks SELECT i,'old',1,'','[]' FROM n");
  const next=JSON.parse(await indexNote(note('Серия','А'.repeat(400)+'Б'.repeat(200))));
  assert.equal(next.total,2);
  assert.equal(db.prepare("SELECT count(*) AS n FROM chunks WHERE source='Серия'").get()?.n,next.completed);
  assert.equal(db.prepare('SELECT count(*) AS n FROM chunks').get()?.n,2048);
});

test('Nano · достоверные цитаты для двух частей вопроса, прежний ответ не подменяет источник',async t=>{
  const {calls,ask}=fixture(t);
  const docs=[posters,note('Согласие','До публикации нужно получить согласие лектора.'),
    note('Копия','Инженер Лев проверяет восстановление одной записи первого числа каждого месяца.')];
  const q='Что нужно получить до публикации и когда инженер проверяет восстановление записи?';
  const result=await ask('multi',q,docs);
  assert.equal(result.mode,'extract');
  assert.match(result.answer,/согласие лектора\. \[1\]/);
  assert.match(result.answer,/первого числа каждого месяца\. \[2\]/);
  assert.deepEqual(result.sources.map((s:{id:string})=>s.id),['Согласие','Копия']);
  const previous={id:'multi',question:q,answer:'придуманное утверждение',sourceIds:['Копия']};
  const followup=await ask('more','А когда?',[docs[2]],true,{previous});
  assert.equal(followup.previousId,'multi');
  assert.match(followup.answer,/первого числа/);
  assert.doesNotMatch(JSON.stringify(calls.prompts.at(-1)),/придуманное утверждение|синий фон|согласие лектора/);
  const other=await ask('more','А когда?',[posters],true,{previous});
  assert.ok(!JSON.stringify(other).includes('первого числа'));
});

test('Nano · составной вопрос оставляет прямые цитаты по обеим темам без соседних фактов',async t=>{
  const {calls,ask}=fixture(t);
  const docs=[
    note('Публикация','До публикации координатор должен получить согласие лектора.'),
    note('Копия','Инженер Лев создаёт резервную копию. Инженер Лев проверяет восстановление записи первого числа каждого месяца.'),
    note('Доступ','До публикации инженер проверяет доступ в хранилище.'),
  ];
  calls.reply='3,4';
  const result=await ask('both','Что нужно получить до публикации и когда инженер проверяет восстановление записи?',docs);
  assert.equal(result.mode,'extract');
  assert.match(result.answer,/согласие лектора/);
  assert.match(result.answer,/восстановление записи первого числа/);
  assert.doesNotMatch(result.answer,/доступ|создаёт/);
  assert.equal(result.sources.length,2);
});

test('Nano · убирает постороннюю цитату и перенумеровывает выбранные источники',async t=>{
  const {calls,ask}=fixture(t);
  const docs=[note('Резервная копия исходников','Координатор хранит записи 30 дней.'),
    note('Инструкция','Инженер Лев создаёт резервную копию каждую пятницу в 19:00.')];
  const q='Кто и когда делает резервную копию?';
  for(const reply of ['1,2','2','2,2,1']) {
    calls.reply=reply;
    const result=await ask('copy-'+reply,q,docs);
    assert.equal(result.answer,docs[1].body+' [1]');
    assert.deepEqual(result.sources.map((s:{id:string})=>s.id),['Инструкция']);
  }
});

test('Nano · длинная заметка оставляет место для второго источника, порядок его фраз сохранён',async t=>{
  const {ask}=fixture(t);
  const first=note('Лектор','Для публикации нужно получить согласие лектора. '+'А'.repeat(340)+'.');
  const second=note('Копия','Копию делают по пятницам. Инженер проверяет восстановление каждый месяц. '+'Б'.repeat(290)+'.');
  const result=await ask('long','Что нужно получить для публикации и когда инженер проверяет восстановление?',[first,second]);
  assert.equal(result.sources.length,2);
  assert.match(result.answer,/согласие лектора/);
  assert.match(result.answer,/каждый месяц/);
  assert.match(result.sources[1].body,/пятницам\.\s+Инженер/);
});

test('Nano · нет подтверждения при пустом индексе, нерелевантном вопросе и произвольной генерации',async t=>{
  const {calls,ask}=fixture(t);
  assert.equal((await ask('empty','Какая афиша?',[])).mode,'insufficient');
  const unknown=await ask('other','Какого цвета зебра?',[posters]);
  assert.equal(unknown.mode,'insufficient');
  assert.deepEqual(unknown.sources,[]);
  assert.equal(calls.prompts.length,0);
  for (const reply of ['0','27','1. Ответ: красный','1, 0']) {
    calls.reply=reply;
    const result=await ask('bad-'+reply,'Какой фон афиши?',[posters]);
    assert.equal(result.mode,'insufficient');
    assert.doesNotMatch(result.answer,/красный|синий/);
    assert.deepEqual(result.sources,[]);
    assert.equal(result.chars,0);
  }
  calls.reply='1';
  const synonym=await ask('ok','Как оформлен плакат?',[posters]);
  assert.equal(synonym.mode,'extract');
  assert.match(synonym.answer,/синий фон/);
});

test('Nano · объём архива и уточнение вычисляются по первоисточникам с проверкой единиц и конфликтов',async t=>{
  const {calls,ask}=fixture(t);
  const docs=[posters,note('Старая заявка','В архиве осталось 93 ГБ.'),reserve,profile];
  const question='Сколько места нужно для 13 лекций с резервом?';
  const result=await ask('archive',question,docs);
  assert.equal(result.mode,'calculation');
  assert.match(result.answer,/58,5 ГБ.*71 ГБ/);
  assert.deepEqual(result.sources.map((s:{id:string})=>s.id),['Профиль','Политика архива']);
  assert.match((await ask('raw','Сколько места нужно для 10 лекций без резерва?',[profile])).answer,/45 ГБ/);
  const more=await ask('archive2','А для 18?',docs,false,{previous:{id:'archive',question}});
  assert.equal(more.previousId,'archive');
  assert.match(more.answer,/98 ГБ/);
  const missing=await ask('missing',question,[profile],true);
  assert.equal(missing.mode,'insufficient');
  assert.deepEqual(missing.sources,[]);
  assert.equal(missing.chars,0);
  const invalid=await ask('overflow',question,[reserve,note('Ошибка','Лекция 90 минут. 9999999999999999 ГБ/ч.')]);
  assert.equal(invalid.mode,'insufficient');
  assert.match(invalid.answer,/Проверьте значения/);
  assert.deepEqual(invalid.sources,[]);
  assert.equal((await ask('missing-rate',question,[reserve,note('Tmp','Лекция 90 минут. Объём архива 300 ГБ.')])).mode,'insufficient');
  assert.equal((await ask('wrong-rate',question,[reserve,note('Tmp','Лекция 90 минут. За 2 часа получаются 6 ГБ.')])).mode,'insufficient');
  const raw={id:'raw',question:'Сколько места нужно для 10 лекций без резерва?'};
  assert.match((await ask('again','А для 18?',[profile],true,{previous:raw})).answer,/81 ГБ\. \[1\]/);
  const changed={id:'with',question:'А для 18 лекций с резервом? '+raw.question};
  assert.match((await ask('updated','А для 25?',docs,false,{previous:changed})).answer,/135 ГБ/);
  const conflict=await ask('conflict',question,[...docs,note('Проект','Резерв 15%.')]);
  assert.equal(conflict.mode,'insufficient');
  assert.match(conflict.answer,/расходятся/);
  assert.deepEqual(conflict.sources.map((s:{id:string})=>s.id).sort(),['Политика архива','Проект']);
  assert.deepEqual(conflict.answer.match(/\[\d+\]/g),['[1]','[2]']);
  const same=await ask('one-conflict',question,[profile,note('Черновик','Резерв 15%. Резерв 20%.')]);
  assert.deepEqual(same.sources.map((s:{id:string})=>s.id),['Черновик']);
  assert.deepEqual(same.answer.match(/\[\d+\]/g),['[1]']);
  assert.equal(calls.prompts.length,0);
});

test('Nano · ограничение поиска не отбрасывает подходящий материал в конце большого проекта',async t=>{
  const {ask}=fixture(t);
  const docs=[...Array.from({length:513},(_,i)=>note('№'+i,'Прочая информация.')),posters];
  const result=await ask('big','Как оформить афишу?',docs);
  assert.equal(result.indexed,512);
  assert.equal(result.omitted,2);
  assert.equal(result.sources[0].id,posters.id);
  const emoji=note('a','Фон афиши зелёный. '+'🖼'.repeat(1000),1,'🖍'.repeat(100));
  const edge=await ask('unicode','Какой фон афиши?', [emoji]);
  assert.match(edge.answer,/зелёный/);
  assert.doesNotMatch(JSON.stringify(edge),/\ufffd/u);
});

test('Nano · кэш старого формата совместим и ограничен, старый отчёт без версии не переиспользуется',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec("CREATE TABLE chunks(hash TEXT PRIMARY KEY, source TEXT, version INTEGER, body TEXT, vector TEXT);"+
    "CREATE TABLE answers(id TEXT PRIMARY KEY, report TEXT);"+
    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<2050) INSERT INTO chunks SELECT i,'old',1,'','[]' FROM n;"+
    "INSERT INTO answers SELECT hash,'old' FROM chunks LIMIT 130;");
  const memory=createMemory(db);
  assert.equal(db.prepare('SELECT count(*) AS n FROM chunks').get()?.n,2048);
  assert.equal(db.prepare('SELECT count(*) AS n FROM answers').get()?.n,128);
  const saved=JSON.parse(await memory.answer('130','Что нового?',[]));
  assert.equal(saved.mode,'insufficient');
  for(let i=0;i<130;i++) await memory.answer('t'+i,'Что нового?',[]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM answers').get()?.n,128);
  assert.equal(db.prepare('SELECT count(*) AS n FROM answer_keys').get()?.n,128);
});
