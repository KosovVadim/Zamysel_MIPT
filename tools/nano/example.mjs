// The private demo is always reached through the local end of the SSH tunnel.
// The capability stays in memory. A repeated run reuses identical questions.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { join } from 'node:path'

const {values}=parseArgs({options:{run:{type:'boolean'}}})
const host=process.env.NANO_SSH_HOST||'nano'
const remote='/opt/zamysel/workspace/state/'
execFileSync(join(import.meta.dirname,'connect.sh'),['--check'],{stdio:'inherit'})
const read=name=>execFileSync('ssh',['-o','BatchMode=yes','-o','ConnectTimeout=10',host,'cat '+remote+name],
  {encoding:'utf8',timeout:15000})
const origin='http://127.0.0.1:18320'
const key=read('link').trim().split('#')[1]
if(!key)throw Error('Не найдена гостевая ссылка демонстрации')
const headers={origin,'content-type':'application/json'}
async function request(path,body,more={}) {
  const res=await fetch(origin+path,{method:body?'POST':'GET',headers:{...headers,...more},redirect:'error',
    body:body&&JSON.stringify(body),signal:AbortSignal.timeout(20000)})
  if(!res.ok)throw Error('HTTP '+res.status+' · '+path)
  return res
}
const chat=async (body={})=>(await request('/infobot',body,{'x-chat-key':key})).json()
const first=await chat()
const states={idle:'на связи',busy:'в работе',error:'ошибка',stopped:'остановлен',
  todo:'к работе',doing:'в работе',done:'готово',blocked:'есть препятствие'}
const account=JSON.parse(read('account.json'))
assert.equal(account.id,first.projectId)
const auth=await request('/api/v1/auth/login',{login:account.login,password:account.password})
const cookie=auth.headers.get('set-cookie').split(';')[0]
try {
  const base='/api/v1/projects/'+first.projectId
  const get=async path=>(await request(base+path,undefined,{cookie})).json()
  const {items:nodes}=await get('/nodes?limit=100')
  console.log(first.name)
  for(const node of nodes)console.log(node.title,'·',node.connection?.online?states[node.connection.state]:'нет связи',
    '· в работе',node.running,'· ожидают',node.pending)
  const editor=nodes.find(n=>n.connection?.kind==='worker')
  const map=await get('/graph')
  console.log('Объектов',map.items.length,'· связей',map.items.reduce((n,t)=>n+t.links.length,0))
  const task=map.items.find(i=>i.type==='task'&&i.title==='Размер обложки для афиши')
  if(values.run){
    assert.ok(editor?.connection.online && first.worker?.online,'Дождитесь подключения обоих исполнителей')
    assert.ok(task,'Нет демонстрационной задачи редактора')
  }
  if(task){
    const deadline=Date.now()+360000
    let job=await get('/objects/'+task.id)
    while(values.run && ['todo','doing'].includes(job.fields.status) && Date.now()<deadline){
      await sleep(2500)
      job=await get('/objects/'+task.id)
    }
    console.log(job.title,'·',states[job.fields.status])
    if(job.fields.status==='done')console.log(job.fields.result)
    if(values.run){
      assert.equal(job.fields.status,'done')
      assert.match(job.fields.result,/1920\s*[xх×]\s*1080/iu)
    }
  }
} finally { await request('/api/v1/auth/logout',{},{cookie}).catch(()=>{}) }

if(!values.run)process.exit(0)
const id=str=>createHash('sha256').update('media-demo-1:'+str).digest('hex').slice(0,36)
async function waitFor(collection,jobId){
  const deadline=Date.now()+360000
  while(Date.now()<deadline) {
    const row=(await chat())[collection].find(t=>t.id===jobId)
    if(!row)throw Error('Задание недоступно в истории чата')
    if(row.status==='blocked')throw Error('Задача остановлена. Откройте карточку '+row.id)
    if(row.status==='done')return row
    await sleep(2500)
  }
  throw Error('Нет результата за шесть минут. Проверьте очередь Nano.')
}
const material={title:'Хранение исходников',body:'Координатор хранит исходники лекций 30 календарных дней со дня публикации. Перед удалением Илья проверяет резервную копию. Если копия не открывается, инженер Лев восстанавливает запись.'}
const existing=(await chat({overview:true})).docs.find(n=>n.title===material.title && n.body===material.body)
const job=existing && first.indexes.find(j=>j.materialId===existing.id)
const index=await waitFor('indexes',job?.id??(await chat({requestId:id('note'),material})).submitted)
const info=JSON.parse(index.result)
assert.equal(info.version,index.version)
assert.equal(info.dimensions,384)
console.log('Индекс ·',index.title,'· v'+info.version,'·',info.storage)
async function ask(question,expected,{materialId,previousId}={}){
  const scope=(task,relation)=>task.links.find(l=>l.relation===relation)?.toId
  const existing=(await chat()).tasks.find(t=>t.title===question && scope(t,'about')===materialId && scope(t,'mentions')===previousId)
  const data={question,materialId,previousId}
  const job=existing?.id??(await chat({...data,requestId:id(JSON.stringify(data))})).submitted
  const row=await waitFor('tasks',job)
  const report=JSON.parse(row.result)
  console.log('\n'+question+'\n'+report.answer)
  console.log(report.sources.map(s=>s.title+' · v'+s.version).join(' / '))
  assert.match(report.answer,expected)
  assert.ok(report.sources.length)
  if(materialId)assert.ok(report.sources.every(s=>s.id===materialId))
  if(previousId)assert.equal(report.previousId,previousId)
  return row.id
}
await ask('Сколько дней хранят исходники лекций?',/30 календарных дней/iu,{materialId:index.materialId})
const archive=await ask('Сколько места нужно для 13 лекций с резервом?',/71 ГБ/u)
const more=await ask('А для 18?',/98 ГБ/u,{previousId:archive})
await ask('А для 25?',/135 ГБ/u,{previousId:more})
await ask('Что нужно получить до публикации и когда инженер проверяет восстановление записи?',/(?=[\s\S]*согласие)(?=[\s\S]*первого числа)/iu)
