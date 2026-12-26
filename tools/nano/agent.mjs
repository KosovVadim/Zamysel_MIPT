import https from 'node:https'
import { checkServerIdentity } from 'node:tls'
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
if(process.env.STATE_DIRECTORY) process.chdir(process.env.STATE_DIRECTORY)
const {answer,indexNote}=await import('./rag.mjs')

const {login,password,id,node} = JSON.parse(readFileSync('account.json'))
const host='zamysel-production.up.railway.app'
const project='/projects/'+id
let cookie=''
async function api(path,body) {
  // A new connection can time out even when the next one works. Mutations
  // carry stable request IDs, so a retry cannot finish the same job twice.
  for(let attempt=0;;attempt++){
    try { return await request(path,body) }
    catch(error) {
      if(attempt>=3 || !['ETIMEDOUT','ECONNRESET','EAI_AGAIN','ENETUNREACH','EHOSTUNREACH'].includes(error.code))throw error
      await sleep(500*(attempt+1))
    }
  }
}
function request(path,body) {
  return new Promise((resolve,reject)=>{
    const req=https.request({
      hostname:host, port:443,
      // Railway отвечает общим сертификатом *.up.railway.app. На линии Nano
      // согласование с SNI зависает. Проверяем сертификат по полному имени сервиса.
      servername:'', rejectUnauthorized:true,
      checkServerIdentity:(_,cert)=>checkServerIdentity(host,cert),
      signal:AbortSignal.timeout(20000),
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
    req.on('socket',socket=>{
      if(!socket.connecting)return
      const deadline=setTimeout(()=>req.destroy(Object.assign(Error('Railway connect timeout'),{code:'ETIMEDOUT'})),4500)
      const clear=()=>clearTimeout(deadline)
      socket.once('secureConnect',clear)
      socket.once('close',clear)
    })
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
const indexMarker='Инфобот · Индексация'
async function material(task) {
  const full=await api(project+'/objects/'+task.id)
  const link=full.links.find(l=>l.relation==='about' && l.type==='note')
  if(!link)return
  const note=await api(project+'/objects/'+link.toId)
  return {id:note.id,title:note.title,version:note.version,body:note.fields.body||''}
}
async function progress(task,completed,total){
  const {results:[r]}=await api(project+'/mutations',{operations:[{
    op:'patch',objectId:task.id,baseVersion:task.version,
    requestId:task.id+'-index-'+task.version+'-'+completed,
    patch:{fields:{result:JSON.stringify({completed,total})}}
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
      if(item.type==='task' && (item.fields.description===indexMarker || item.fields.description==='Инфобот · RAG' ||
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
  const task=items.find(t=>[indexMarker,'Инфобот · RAG'].includes(t.fields.description) && ['todo','doing'].includes(t.fields.status))
  if(!task)return false
  if(task.fields.status==='todo')await work(task,'doing')
  console.log('processing',task.id)
  try {
    const note=await material(task)
    const indexing=task.fields.description===indexMarker
    if(indexing && !note)throw Error('Missing material')
    const report=indexing
      ? await indexNote(note,(completed,total)=>progress(task,completed,total))
      : await answer(task.id,task.title,note?[note]:await documents(),Boolean(note))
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
