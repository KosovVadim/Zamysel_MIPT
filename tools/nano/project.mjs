import fs from 'node:fs'
import {randomUUID} from 'node:crypto'

export const origin = 'https://zamysel-production.up.railway.app'
const file = '.local/nano/account.json'
const existing = fs.existsSync(file)
const account = existing ? JSON.parse(fs.readFileSync(file)) :
  {login:'nano.'+randomUUID().slice(0,8),password:randomUUID()}
function save(){
  fs.writeFileSync(file, JSON.stringify(account,null,2),{mode:0o600})
}
let cookie
export async function api(path,body){
  const res = await fetch(origin+'/api/v1'+path,{
    method:body?'POST':'GET',headers:{origin,'Content-Type':'application/json',cookie:cookie||''},
    body:JSON.stringify(body),signal:AbortSignal.timeout(20000)
  })
  const data = await res.json()
  if(!res.ok) throw Error(path+' '+JSON.stringify(data.error))
  if(res.headers.has('set-cookie')) cookie=res.headers.get('set-cookie').split(';')[0]
  return data
}
save()
await api(existing?'/auth/login':'/auth/signup',existing?{login:account.login,password:account.password}:{...account,name:'Инфобот'})
if(!account.id){
  account.id=(await api('/projects',{name:'Медиатека • Физтех',description:'Планирование архива лекций и резервного копирования',requestId:'media-nano'})).id
  save()
}
export const path='/projects/'+account.id
export async function mutate(op){
  const {results:[r]}=await api(path+'/mutations',{operations:[{requestId:randomUUID(),...op}]})
  if(!r.ok) throw Error(JSON.stringify(r.error))
  return r
}
export const create=(type,title,fields,links=[])=>mutate({op:'create',object:{type,title,fields,links}})
async function seed(key,...args){
  if(!account[key]){
    account[key]=(await create(...args)).objectId
    save()
  }
  return account[key]
}
await seed('shared','shared_context','Политика архива',{body:'После копирования оставляем резерв 20% сверх объёма записей. Ёмкость округляем вверх до целого ГБ.'})
const doc=await seed('doc','note','Профиль видеозаписи',{body:'Для лекций используем 1080p. Один час записи занимает 3 ГБ. Продолжительность одной лекции 90 минут.'})
await seed('other','note','Оформление афиши',{body:'Для афиши используем синий фон и белый логотип.'})
export const nodeId=await seed('node','node','Nano · SSH',{agent:'Инфобот',tools:['SSH','Node.js','RAG'],purpose:'Расчёт объёма архива лекций',memory:'Сохраняю индекс, источники и расчёты на Nano.'},[doc,account.other].map(toId=>({relation:'context',toId})))
export const link=origin+'/#/p/'+account.id
console.log(link)
