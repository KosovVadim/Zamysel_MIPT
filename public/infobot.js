import { api, appearance, copy, h, toast } from '/ui.js'
import { evidence, knowledgeGraph, readAnswer } from '/knowledge.js'

const el=id=>document.getElementById(id)
const key=location.hash.slice(1)
el('theme').append(appearance())
const form=document.querySelector('article form')
const field=form.querySelector('textarea')
const submit=form.querySelector('button')
const history=el('history')
let data, timer, sending=false, selected, retry, replyTo, retryIndex, rendered
const statuses={todo:'В очереди',doing:'В работе',blocked:'Остановлено',done:'Готово'}
const date=value=>new Date(value).toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})
function connection() {
  const w=data.worker, s=el('signal')
  s.dataset.state=!data.active?'paused':w?.online?w.state:'offline'
  s.textContent=!data.active?'Nano на паузе':!w?'Нет сигнала Nano':!w.online?'Nano вне сети':
    ({idle:'Nano на связи',busy:'Nano в работе',stopped:'Nano остановлен',error:'Ошибка Nano'})[w.state]
  s.title=w?'Последний сигнал · '+date(w.seenAt):'Исполнитель ещё не прислал статус'
}
const focused=t=>t?.links?.find(l=>l.relation==='about' && l.type==='note')
function parentLink(task) {
  const link=task.links?.find(l=>l.relation==='mentions')
  const box=el('parent')
  box.hidden=!link
  box.replaceChildren()
  if(!link)return
  const label='В ответ на «'+link.title+'»'
  const parent=data.tasks.find(t=>t.id===link.toId)
  box.append(parent?h('button',{onclick:()=>pick(parent.id)},label):label)
}
function reply(task) {
  replyTo=task?.id
  const box=el('reply')
  box.hidden=!task
  box.querySelector('span').textContent=task?'Уточнение к вопросу «'+task.title+'». Учту до трёх вопросов этой ветки.':''
  if(task){
    focusNote.value=focused(task)?.toId||''
    watched=focusNote.value
    indexing()
    field.focus()
  }
}
el('reply').querySelector('button').onclick=()=>{reply();indexing();field.focus()}
function pick(id) {
  reply()
  selected=id
  draw()
  indexing()
}
function draw(){
  connection()
  const base='/#/p/'+data.projectId
  el('full').href=base
  el('project').textContent='Обзор проекта →'
  const task=data.tasks.find(t=>t.id===selected)||data.tasks[0]
  history.disabled=!task
  el('question').hidden=!task
  el('flow').hidden=!task
  if(!task){
    el('answer').textContent='Задайте первый вопрос по проекту.'
    el('ranking').textContent='Выберите заметку или задайте вопрос по всему проекту.'
    for(const id of ['parent','copy','continue'])el(id).hidden=true
    for(const id of ['links','status','sources','models','count'])el(id).replaceChildren()
    rendered=null
    return
  }
  selected=task.id
  history.value=selected
  const stamp=JSON.stringify([task.id,task.status,task.updated,task.links,data.notes.map(n=>[n.id,n.version])])
  if(rendered===stamp)return
  rendered=stamp
  const report=readAnswer(task)
  parentLink(task)
  el('question').textContent=task.title
  el('status').textContent=statuses[task.status]
  el('status').dataset.state=task.status
  el('answer').textContent=report?.answer||(running(task)?(task.status==='doing'?'Nano подбирает фрагменты и формирует ответ…':'Вопрос ждёт обработки на Nano.'):(task.result||'Нет ответа'))
  const taskLabel='Задача #'+task.id.slice(0,8)
  const scope=focused(task)?.title||'Весь проект'
  el('links').replaceChildren(date(task.created),' · ',key?taskLabel:h('a',{href:base+'/o/'+task.id,target:'_blank',rel:'noopener'},taskLabel+' ↗'),' · ',scope)
  el('continue').hidden=!report || (!!focused(task) && !data.notes.some(n=>n.id===focused(task).toId))
  el('continue').onclick=()=>reply(task)
  el('copy').hidden=!report
  el('copy').onclick=async()=>{
    const refs=report.sources.map((s,i)=>'['+(i+1)+'] '+s.title+' · v'+s.version+(!key && validId(s.id)?' · '+location.origin+base+'/o/'+s.id:''))
    toast(await copy([task.title,report.answer,...refs].join('\n'))?'Ответ и источники скопированы':'Выделите ответ для копирования')
  }
  el('flow').replaceChildren()
  const steps=[['Чат','Вопрос принят'],['Задача','#'+task.id.slice(0,8)],['Nano',task.status==='todo'?'Назначено':task.status==='done'?'Завершено':statuses[task.status]],['Поиск',report?report.sources.length+' из '+report.indexed+' фрагментов':'E5 · SQLite'],['Ответ',statuses[task.status]]]
  steps.forEach(([title,value],i)=>{
    if(i)el('flow').append(h('b',{},'→'))
    el('flow').append(h('div',{},h(i<2||report||i===2&&task.status==='doing'?'strong':'span',{},title),h('small',{},value)))
  })
  el('sources').replaceChildren()
  el('count').textContent=report?String(report.sources.length):''
  const note=report?.mode==='insufficient'?'Попробуйте уточнить вопрос или добавить недостающие данные.':
    report?.mode==='calculation'?'Расчёт выполнен по значениям из указанных материалов.':
    'Сходство с вопросом помогает выбрать фрагменты. Оно не оценивает достоверность ответа.'
  el('ranking').textContent=report?note+(report.omitted?' Из-за лимита пропущено фрагментов: '+report.omitted+'.':''):
    'Здесь появятся фрагменты, которые Nano выберет для ответа.'
  for(const [i,s] of (report?.sources||[]).entries()){
    const current=data.notes.find(n=>n.id===s.id)
    const details=h('details',{open:i===0},
      h('summary',{},'['+(i+1)+'] '+s.title),h('small',{},'Версия '+s.version+(s.part?' · Фрагмент '+s.part:'')+(Number.isFinite(s.cosine)?' · Сходство '+s.cosine.toLocaleString('ru'):'')),
      current && current.version!==s.version && h('small',{class:'stale'},'Есть новая версия · v'+current.version),
      Number.isFinite(s.cosine)&&h('meter',{min:0,max:1,value:Math.max(0,s.cosine)}),h('p',{},s.body),
      !key&&validId(s.id)&&h('a',{href:base+'/o/'+s.id,target:'_blank',rel:'noopener'},'Документ в проекте ↗'))
    el('sources').append(details)
  }
  if(report)el('answer').replaceChildren(...report.answer.split(/(\[\d+\])/).map(text=>{
    const ref=/^\[(\d+)\]$/.exec(text)
    if(!ref || !report.sources[+ref[1]-1])return text
    const details=el('sources').children[+ref[1]-1]
    return h('button',{class:'citation','aria-label':'Открыть источник '+ref[1],onclick:()=>{
      details.open=true
      details.querySelector('summary').focus()
      details.scrollIntoView({block:'nearest'})
    }},text)
  }))
  el('models').textContent=report?'Nano · '+report.engine+' · '+report.model+' · SQLite'+(report.chars?' · '+report.chars+' зн.':''):''
}
const validId=id=>typeof id==='string'&&/^[a-f0-9-]{36}$/i.test(id)
async function request(body){
  const response=await fetch('/infobot',{method:'POST',headers:{'Content-Type':'application/json','X-Chat-Key':key},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)})
  const result=await response.json()
  if(!response.ok) {
    if(response.status===401 || response.status===404 && !Object.keys(body).length) {
      // A revoked guest link must not keep showing the previous conversation.
      data=undefined
      rendered=null
      document.querySelectorAll('dialog[open]').forEach(d=>d.close())
      document.querySelectorAll('.intro, .library, #ingest, section, #flow, #project').forEach(n=>n.hidden=true)
      el('login').hidden=false
    }
    throw Error(result.error.message)
  }
  return result
}
el('closeGraph').onclick=()=>el('graph').close()
let graph
el('graph').onclose=()=>{
  graph?.destroy()
  el('graphBody').replaceChildren()
}
el('showGraph').onclick=async()=>{
  const body=el('graphBody')
  body.textContent='Загружаю связи…'
  el('graph').showModal()
  try{
    const task=data.tasks.find(t=>t.id===selected)
    const report=readAnswer(task)
    let items,open
    if(key){
      const info=await request({overview:true})
      const node={id:data.nodeId,type:'node',title:info.node,links:info.materials,sources:[]}
      const docs=info.docs.map(d=>({...d,links:[],sources:[]}))
      const tasks=data.tasks.map(t=>({...t,type:'task',sources:readAnswer(t)?.sources.map(s=>s.id)??[]}))
      items=[node,...docs,...tasks]
      open=id=>{
        const item=items.find(n=>n.id===id)
        const dialog=el('graphCard')
        el('graphCardTitle').textContent=item.title
        const text=item.body??(item===node?info.purpose:readAnswer(item)?.answer??statuses[item.status])
        el('graphCardBody').textContent=text
        dialog.showModal()
      }
    }else{
      items=(await api('GET','/projects/'+data.projectId+'/graph')).items
      open=id=>window.open('/#/p/'+data.projectId+'/o/'+id,'_blank','noopener')
    }
    if(!el('graph').open)return
    graph=knowledgeGraph({items,initialId:task?.id??data.nodeId,open,storageKey:key?undefined:'chat:'+data.projectId})
    body.replaceChildren(graph.root)
    if(report)body.append(evidence(report,key?null:open,task.title))
  }catch(error){body.textContent=error.message}
}
el('closeGraphCard').onclick=()=>el('graphCard').close()
el('close').onclick=()=>el('overview').close()
el('project').onclick=async e=>{
  e.preventDefault()
  try{
    const info=await request({overview:true})
    el('overviewTitle').textContent=info.name
    el('description').textContent=info.description
    el('node').textContent=info.node+' · '+info.purpose
    el('board').replaceChildren(...data.tasks.map(t=>h('button',{onclick:()=>{
      pick(t.id)
      el('overview').close()
    }},statuses[t.status]+' · '+t.title)))
    el('materials').replaceChildren(...info.docs.map(d=>h('details',{},h('summary',{},d.title+' · v'+d.version),h('p',{},d.body),
      d.type==='note'&&data.notes.some(n=>n.id===d.id)&&h('button',{onclick:()=>{
        el('overview').close()
        focusNote.value=d.id
        focusNote.onchange()
      }},'Спросить по материалу'))))
    el('overview').showModal()
  }catch(e){el('error').textContent=e.message}
}
const noteForm=el('noteForm')
const focusNote=el('focusNote')
let retryNote, watched, ready=false,revision=0
const running=t=>['todo','doing'].includes(t.status)
function indexing(){
  const job=data.indexes.find(t=>t.materialId===focusNote.value)
  const note=data.notes.find(n=>n.id===focusNote.value)
  const unavailable=!!focusNote.value&&!note
  el('ingest').hidden=!focusNote.value
  el('reindex').hidden=true
  ready=!job&&!unavailable
  if(unavailable) {
    el('noteName').textContent='Материал недоступен'
    el('phase').dataset.state='unknown'
    el('phase').textContent='Отправка приостановлена'
    el('metrics').textContent='Выберите другой материал или явно укажите «Весь проект».'
    el('progress').hidden=el('askNote').hidden=true
  }
  if(note && !job) {
    el('noteName').textContent=note.title
    el('phase').dataset.state='unknown'
    el('phase').textContent='Версия '+note.version
    el('metrics').textContent='Nano прочитает текущую версию при первом вопросе.'
    el('progress').hidden=el('askNote').hidden=true
    el('reindex').hidden=false
  }
  if(note && job){
    let info={}
    try{info=JSON.parse(job.result)||{}}catch{}
    ready=job.status==='done'&&info.source===job.materialId&&info.version===job.version&&info.total>0&&info.completed===info.total
    el('noteName').textContent=job.title
    el('phase').dataset.state=job.status
    el('phase').textContent=ready?'В индексе Nano':job.status==='todo'?'В очереди Nano':
      job.status==='doing'?'Индексируется на Nano':job.status==='blocked'?'Индексация остановлена':'Версия изменилась'
    el('progress').hidden=!running(job)
    if(info.total){
      el('progress').max=info.total
      el('progress').value=info.completed
    }else el('progress').removeAttribute('value')
    el('metrics').textContent=ready?
      'Версия '+info.version+' · Фрагментов: '+info.completed+' · '+info.engine+' · '+info.dimensions+' измерения · '+info.storage:
      job.status==='blocked'?'Материал сохранён. Проверьте ноду в проекте.':
      job.status==='todo'?'Заметка сохранена в проекте. Жду подключения ноды.':
      job.status==='doing'?(info.total?'Записано в SQLite: '+info.completed+' из '+info.total+' фрагментов':'Nano строит векторы с помощью E5…'):
      'Обновите индекс, чтобы задать вопрос по новой версии.'
    el('askNote').hidden=!ready
    el('reindex').hidden=ready||running(job)
  }
  field.placeholder=unavailable?'Сначала выберите область поиска…':note?'Спросите по материалу «'+note.title+'»…':'Спросите о материалах проекта…'
  el('examples').hidden=!!focusNote.value||!!replyTo
  submit.disabled=sending||!ready||!data.active
  el('reindex').disabled=el('addNote').disabled=sending||!data.active
}
function refresh(){
  clearTimeout(timer)
  const pending=data?.indexes.some(running)||data?.tasks.some(running)
  timer=setTimeout(()=>{if(!document.hidden&&!sending)load()},pending?1400:25000)
}
async function load(body={}){
  clearTimeout(timer)
  const generation=++revision
  try{
    const result=await request(body)
    if(generation!==revision)return false
    data=result
    el('error').textContent=''
    if(!el('login').hidden) {
      document.querySelectorAll('.intro, .library, section, #project').forEach(n=>n.hidden=false)
      el('login').hidden=true
    }
    el('name').textContent=data.name
    if(body.question){
      reply()
      selected=data.submitted
      field.value=''
      retry=null
    }
    const index=data.indexes.find(t=>t.id===data.submitted)
    if(index)reply()
    const previous=index?.materialId||focusNote.value||watched
    if(!data.tasks.some(t=>t.id===selected))selected=data.tasks[0]?.id
    history.replaceChildren(...data.tasks.map(t=>new Option(statuses[t.status]+' · '+t.title,t.id)))
    focusNote.replaceChildren(new Option('Весь проект',''),...data.notes.map(t=>new Option(t.title,t.id)))
    if(previous) {
      // Never widen a draft to the whole project when a poll loses its source.
      if(!data.notes.some(t=>t.id===previous)) {
        const missing=new Option('Материал недоступен',previous)
        missing.disabled=true
        focusNote.append(missing)
      }
      focusNote.value=previous
    }
    watched=focusNote.value
    draw()
    indexing()
    el('showGraph').disabled=false
    return true
  }catch(e){
    el(body.material?'noteError':'error').textContent=e.message
    return false
  }finally{if(generation===revision)refresh()}
}
focusNote.onchange=()=>{
  reply()
  watched=focusNote.value
  indexing()
  if(ready)field.focus()
}
el('reindex').onclick=async()=>{
  if(sending||!focusNote.value)return
  sending=true
  if(retryIndex?.reindexId!==focusNote.value)retryIndex={requestId:crypto.randomUUID(),reindexId:focusNote.value}
  indexing()
  if(await load(retryIndex))retryIndex=null
  sending=false
  if(data)indexing()
}
el('askNote').onclick=()=>field.focus()
el('addNote').onclick=()=>{
  el('noteError').textContent=''
  el('newNote').showModal()
  el('noteTitle').focus()
}
el('cancelNote').onclick=()=>el('newNote').close()
el('noteBody').oninput=()=>{el('length').textContent=el('noteBody').value.length+' / 4000'}
noteForm.onsubmit=async e=>{
  e.preventDefault()
  if(sending)return
  const title=el('noteTitle').value.trim(),body=el('noteBody').value.trim()
  if(!title||!body){el('noteError').textContent='Введите название и текст.';return}
  if(retryNote?.material.title!==title||retryNote?.material.body!==body)
    retryNote={material:{title,body},requestId:crypto.randomUUID()}
  sending=true
  el('noteError').textContent=''
  for(const control of noteForm.elements)control.disabled=true
  if(await load(retryNote)){
    retryNote=null
    noteForm.reset()
    el('noteBody').oninput()
    el('newNote').close()
    el('ingest').scrollIntoView({block:'nearest'})
  }
  sending=false
  for(const control of noteForm.elements)control.disabled=false
  if(data)indexing()
}
history.onchange=()=>pick(history.value)
form.onsubmit=async e=>{
  e.preventDefault()
  const question=field.value.trim()
  if(!question||sending||!ready||!data?.active)return
  sending=true
  submit.disabled=field.disabled=true
  const materialId=focusNote.value||undefined
  if(retry?.question!==question||retry.materialId!==materialId||retry.previousId!==replyTo)retry={question,materialId,previousId:replyTo,requestId:crypto.randomUUID()}
  await load(retry)
  sending=field.disabled=false
  if(data)indexing()
}
field.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();form.requestSubmit()}}
for(const q of ['Кто проверяет монтаж?','Кто и когда делает резервную копию?','Сколько места нужно для 18 лекций?','Как оформить афишу?']){
  el('examples').append(h('button',{onclick:()=>{field.value=q;field.focus()}},q))
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!sending)load()})
load()
