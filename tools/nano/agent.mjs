import https from 'node:https'
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
if(process.env.STATE_DIRECTORY) process.chdir(process.env.STATE_DIRECTORY)
const {answer}=await import('./rag.mjs')

const {login,password,id,node} = JSON.parse(readFileSync('account.json'))
const host='zamysel-production.up.railway.app'
const project='/projects/'+id
let cookie=''
function api(path,body) {
  return new Promise((resolve,reject)=>{
    const req=https.request({
      hostname:process.env.RELAY || host,port:process.env.RELAY?15444:443,servername:host,
      path:'/api/v1'+path,method:body?'POST':'GET',
      headers:{host,origin:'https://'+host,cookie,'content-type':'application/json'}
    },res=>{
      let text=''
      res.setEncoding('utf8')
      res.on('data',s=>text+=s)
      res.on('end',()=>{
        if(res.statusCode===401) cookie=''
        if(res.statusCode!==200)return reject(Error('Railway '+res.statusCode))
        if(res.headers['set-cookie'])cookie=res.headers['set-cookie'][0].split(';')[0]
        try{resolve(JSON.parse(text))}catch(e){reject(e)}
      })
      res.on('error',reject)
    })
    req.setTimeout(20000,()=>req.destroy(Error('timeout')))
    req.on('error',reject)
    req.end(body?JSON.stringify(body):undefined)
  })
}
async function work(task,status,result) {
  const {results:[r]}=await api(project+'/mutations',{operations:[{
    op:'work',objectId:task.id,nodeId:node,status,result,baseVersion:task.version,
    requestId:task.id+'-'+task.version+'-'+status
  }]})
  if(!r.ok)throw Error(r.error.code)
  task.version=r.version
}
async function documents() {
  const docs=[]
  let cursor
  do{
    const page=await api('/query',{projectId:id,mode:'list',filters:{types:['note','shared_context','task','file']},limit:100,cursor})
    for(const item of page.items) {
      if(item.type==='task' && (item.fields.description==='Инфобот · RAG' ||
        item.fields.description==='Рассчитать объём архива с резервом по правилам проекта.'))continue
      const full=await api(project+'/objects/'+item.id)
      const parts=[full.fields.summary,full.fields.body,full.fields.description,full.fields.result]
      if(item.type==='file' && full.file?.status==='ready'){
        let page=1
        do{
          const content=await api(project+'/files/'+item.id+'?page='+page)
          parts.push(content.text)
          page=content.nextPage
        }while(page)
      }
      docs.push({id:item.id,title:full.title,version:full.version,body:parts.filter(Boolean).join('\n')||full.title})
    }
    cursor=page.nextCursor
  }while(cursor)
  return docs
}
async function tick() {
  if(!cookie)await api('/auth/login',{login,password})
  const {items}=await api(project+'/queue?nodeId='+node+'&status=open&limit=100')
  const task=items.find(t=>t.fields.description==='Инфобот · RAG' && ['todo','doing'].includes(t.fields.status))
  if(!task)return false
  if(task.fields.status==='todo')await work(task,'doing')
  console.log('processing',task.id)
  try {
    const report=await answer(task.id,task.title,await documents())
    await work(task,'done',report)
    console.log('done',task.id)
  }catch(err){
    console.error(err.message)
    await work(task,'blocked','Не удалось получить ответ. Проверьте модели Nano и контекст.')
  }
  return true
}
while(true){
  try{if(!await tick())await sleep(4500)}
  catch(e){console.error(e.message);await sleep(12000)}
}
