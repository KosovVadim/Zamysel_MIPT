import http from 'node:http'
import https from 'node:https'
import { checkServerIdentity } from 'node:tls'
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
if(process.env.STATE_DIRECTORY) process.chdir(process.env.STATE_DIRECTORY)
const {answer,indexNote}=await import('./rag.mjs')

const {login,password,id,node,url} = JSON.parse(readFileSync('account.json'))
const railway='zamysel-production.up.railway.app'
const server=new URL(url??'https://'+railway)
const host=server.hostname
const secure=server.protocol==='https:'
if (!secure && !(server.protocol==='http:' && ['localhost','127.0.0.1'].includes(host)))
  throw Error('Для удалённого сервера нужен HTTPS')
if(server.username||server.password||server.pathname!=='/'||server.search||server.hash)throw Error('Проверьте адрес сервера')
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
    const req=(secure?https:http).request({
      hostname:host, port:server.port||(secure?443:80),
      // Railway отвечает общим сертификатом *.up.railway.app. На линии Nano
      // согласование с SNI зависает. Проверяем сертификат по полному имени сервиса.
      ...(secure && host===railway?{servername:'', rejectUnauthorized:true,
        checkServerIdentity:(_,cert)=>checkServerIdentity(host,cert)}:{}),
      signal:AbortSignal.timeout(20000),
      path:'/api/v1'+path,method:body?'POST':'GET',
      headers:{host:server.host,origin:server.origin,cookie,'content-type':'application/json'}
    },res=>{
      let text=''
      res.setEncoding('utf8')
      res.on('data',s=>text+=s)
      res.on('end',()=>{
        if(res.statusCode===401) cookie=''
        if(res.statusCode!==200)return reject(Object.assign(Error('API '+res.statusCode),{status:res.statusCode}))
        if(res.headers['set-cookie'])cookie=res.headers['set-cookie'][0].split(';')[0]
        try{resolve(JSON.parse(text))}catch(e){reject(e)}
      })
      res.on('error',reject)
    })
    req.on('socket',socket=>{
      if(!socket.connecting)return
      const deadline=setTimeout(()=>req.destroy(Object.assign(Error('API connect timeout'),{code:'ETIMEDOUT'})),4500)
      const clear=()=>clearTimeout(deadline)
      socket.once(secure?'secureConnect':'connect',clear)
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
const questionMarker='Инфобот · RAG'
const focus = task=>task.links.find(l=>l.relation==='about' && l.type==='note')?.toId
async function context(task) {
  const full=await api(project+'/objects/'+task.id)
  if (full.version!==task.version || !full.links.some(l=>l.relation==='routed_to' && l.toId===node))
    throw Error('Task changed')
  const noteId=focus(full)
  const link=full.links.find(l=>l.relation==='mentions' && l.type==='task')
  if (full.chatScope && (full.chatScope.unavailable || full.chatScope.materialId!==noteId ||
      full.chatScope.previousId!==link?.toId))throw Error('Chat scope changed')
  let note,previous
  if(noteId) {
    const doc=await api(project+'/objects/'+noteId)
    note={id:doc.id,title:doc.title,version:doc.version,body:doc.fields.body||doc.fields.summary||''}
  }
  if(link) {
    // Follow at most three explicit replies, newest first. Prior answers never
    // become source text. An edited, deleted or reassigned parent ends the chain.
    const seen=new Set([task.id]), questions=[], sources=new Set()
    let parentId=link.toId
    while(parentId && questions.length<3 && !seen.has(parentId)) {
      seen.add(parentId)
      const parent=await api(project+'/objects/'+parentId)
      if(parent.fields.description!==questionMarker || parent.fields.status!=='done' || focus(parent)!==noteId ||
          !parent.links.some(l=>l.relation==='routed_to' && l.toId===node) ||
          (parent.chatScope && (parent.chatScope.unavailable || parent.chatScope.materialId!==noteId)))
        throw Error('Chat scope changed')
      questions.push(parent.title)
      try {
        for(const s of JSON.parse(parent.fields.result).sources.slice(0,4))
          if(typeof s.id==='string')sources.add(s.id)
      }catch{}
      const next=parent.links.find(l=>l.relation==='mentions' && l.type==='task')?.toId
      parentId=parent.chatScope?.previousId===next?next:undefined
    }
    if(!questions.length)throw Error('Chat scope changed')
    previous={id:link.toId,question:questions.join(' ').slice(0,300).toWellFormed(),sourceIds:[...sources].slice(0,6)}
  }
  return {note,previous}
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
async function documents(taskId) {
  const docs=[]
  let cursor,chars=0
  do{
    const page=await api('/query',{projectId:id,mode:'list',filters:{types:['note','shared_context','task','file']},limit:100,cursor})
    for(const item of page.items) {
      if(item.type==='task' && (item.fields.description===indexMarker || item.fields.description==='Инфобот · RAG' ||
        item.fields.description==='Рассчитать объём архива с резервом по правилам проекта.'))continue
      if(docs.length>=500)throw Error('Corpus limit')
      const full=await api(project+'/objects/'+item.id)
      // A reviewed answer remains useful for other questions. Do not let a
      // retried job cite its own answer through a saved project memory.
      if (item.type==='shared_context' && full.links.some(l=>l.relation==='context' && l.toId===taskId)) continue
      const parts=[full.fields.summary,full.fields.body,full.fields.description,full.fields.result]
      chars+=parts.join('').length
      if (chars>2000000) throw Error('Corpus limit')
      if(item.type==='file' && full.file?.status==='ready'){
        let page=1
        do{
          const content=await api(project+'/files/'+item.id+'?page='+page)
          if(content.text) {
            chars+=content.text.length
            if (chars>2000000) throw Error('Corpus limit')
            parts.push(content.text)
          }
          page=content.nextPage
        }while(page)
      }
      docs.push({id:item.id,title:full.title,version:full.version,body:parts.filter(Boolean).join('\n')||full.title})
    }
    cursor=page.nextCursor
  }while(cursor)
  return docs
}
let state='idle',lastSeen=0,stopping=false,active=true
async function signal(next) {
  state=next
  if(!cookie)return
  try {
    const result=await api(project+'/nodes/'+node+'/heartbeat',{kind:'nano',state})
    active=result.active
    lastSeen=Date.now()
  }catch(error){
    // Older Railway versions still support the queue.
    if(error.status!==404)throw error
    lastSeen=Date.now()
  }
}
async function tick() {
  if(!cookie) {
    await api('/auth/login',{login,password})
    lastSeen=0
  }
  if(Date.now()-lastSeen>24000 || state!=='idle') await signal('idle')
  if(!active)return false
  let cursor,task
  do {
    const page=await api(project+'/queue?nodeId='+node+'&status=open&limit=100'+(cursor?'&cursor='+encodeURIComponent(cursor):''))
    task=page.items.find(t=>[indexMarker,questionMarker].includes(t.fields.description) && ['todo','doing'].includes(t.fields.status))
    cursor=page.nextCursor
  } while(!task && cursor)
  if(!task)return false
  if(task.fields.status==='todo')await work(task,'doing')
  await signal('busy')
  console.log('processing',task.id)
  const timer=setInterval(()=>signal('busy').catch(()=>{}),25000)
  try {
    const {note,previous}=await context(task)
    const indexing=task.fields.description===indexMarker
    if(indexing && !note)throw Error('Missing material')
    const report=indexing
      ? await indexNote(note,(completed,total)=>progress(task,completed,total))
      : await answer(task.id,task.title,note?[note]:await documents(task.id),Boolean(note),{previous})
    await work(task,'done',report)
    console.log('done',task.id)
  }catch(err){
    console.error(err.message)
    // Transient network errors leave 'doing' for the next poll. Version checks
    // prevent publishing the result over a human edit or reassignment.
    if (!cookie || err.status>=500 || err.name==='AbortError' || err.code==='ETIMEDOUT') throw err
    const reason=err.message==='Chat scope changed'?'Материал или предыдущий вопрос изменился. Задайте вопрос заново.':
      err.message==='Corpus limit'
      ?'Слишком большой проект для Nano. Выберите один материал.'
      :'Не удалось получить ответ. Проверьте модели Nano и контекст.'
    await work(task,'blocked',reason)
  }finally{clearInterval(timer)}
  return true
}
const shutdown=new AbortController()
for(const event of ['SIGINT','SIGTERM'])process.once(event,()=>{stopping=true;shutdown.abort()})
while(!stopping){
  let delay=0
  try{if(!await tick())delay=4500}
  catch(e){console.error(e.message);await signal('error').catch(()=>{});delay=12000}
  if(delay)await sleep(delay,undefined,{signal:shutdown.signal}).catch(()=>{})
}
await signal('stopped').catch(()=>{})
if(cookie)await api('/auth/logout',{}).catch(()=>{})
