const fs = require('node:fs')
const {DatabaseSync} = require('node:sqlite')
const db = new DatabaseSync('rag.sqlite')
db.exec('CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, data TEXT NOT NULL)')
const input = JSON.parse(fs.readFileSync(0,'utf8'))
if(input.list){
  console.log(JSON.stringify(db.prepare('SELECT data FROM runs ORDER BY rowid DESC LIMIT 50').all().map(row=>JSON.parse(row.data))))
  process.exit()
}
const {id,question,items}=input
const words = text => new Set(text.toLowerCase().match(/[а-яёa-z0-9]{3,}/g)?.filter(w=>w!=='для').map(w=>w.slice(0,5)))
const terms = words(question+' архив резерв лекции запись продолжительность')
const sources = items.map(({id,title,fields,scope,version})=>{
  const body=fields.body||''
  const matches=[...words(title+' '+body)].filter(w=>terms.has(w))
  return {id,title,scope,version,body,matches}
}).sort((a,b)=>b.matches.length-a.matches.length)
const context=sources.filter(s=>s.matches.length).map(s=>s.body).join(' ')
function fact(pattern){
  const value=Number(context.match(pattern)?.[1])
  if(!value) throw Error('В источниках не хватает данных для расчёта')
  return value
}
const minutes=fact(/(\d+) минут/u)
const rate=fact(/(\d+) ГБ/u)
const reserve=fact(/резерв (\d+)%/iu)
const count=Number(question.match(/(\d+)\s+лекц/iu)?.[1])
if(!Number.isInteger(count)||count<1||count>9999) throw Error('Укажите от 1 до 9999 лекций')
const hours=count*minutes/60
const raw=hours*rate
const total=Math.ceil(raw*(100+reserve)/100)
const answer=`Понадобится ${total} ГБ. ${count} × ${minutes} мин = ${hours} ч. При ${rate} ГБ/ч записи займут ${raw} ГБ. Добавляем ${reserve}% и округляем вверх.`
const run={id,question,sources,answer,total,raw,time:new Date().toISOString(),arch:process.arch}
db.prepare('INSERT OR REPLACE INTO runs VALUES (?,?)').run(id,JSON.stringify(run))
console.log(db.prepare('SELECT data FROM runs WHERE id=?').get(id).data)
