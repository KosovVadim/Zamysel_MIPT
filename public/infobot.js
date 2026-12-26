import { api, h } from '/ui.js'
import { evidence, knowledgeGraph, readAnswer } from '/knowledge.js'

const el=id=>document.getElementById(id)
const key=location.hash.slice(1)
const form=document.querySelector('article form')
const field=form.querySelector('textarea')
const submit=form.querySelector('button')
const history=el('history')
let data, timer, sending=false, selected, retry
const statuses={todo:'В очереди',doing:'В работе',blocked:'Остановлено',done:'Готово'}
const date=value=>new Date(value).toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})
function draw(){
  el('full').href='/#/p/'+data.projectId
  const task=data.tasks.find(t=>t.id===selected)||data.tasks[0]
  if(!task){
    el('answer').textContent='Задайте первый вопрос по проекту.'
    return
  }
  selected=task.id
  history.value=selected
  const report=readAnswer(task)
  const base='/#/p/'+data.projectId
  el('full').href=base
  el('project').textContent='Обзор проекта →'
  el('question').textContent=task.title
  el('status').textContent=statuses[task.status]
  el('answer').textContent=report?.answer||task.result||(task.status==='doing'?'Nano подбирает фрагменты и формирует ответ…':'Задача назначена ноде Nano. Жду начала работы…')
  el('links').replaceChildren(date(task.created),'·',key?'Задача #'+task.id.slice(0,8):h('a',{href:base+'/o/'+task.id,target:'_blank',rel:'noopener'},'Задача #'+task.id.slice(0,8)+' ↗'))
  el('flow').replaceChildren()
  const steps=[['Чат','Вопрос принят'],['Задача','#'+task.id.slice(0,8)],['Nano',task.status==='todo'?'Назначено':'Обработка'],['Поиск',report?report.sources.length+' из '+report.indexed+' фрагментов':'E5 · SQLite'],['Ответ',statuses[task.status]]]
  steps.forEach(([title,value],i)=>{
    if(i)el('flow').append(h('b',{},'→'))
    el('flow').append(h('div',{},h(i<2||report||i===2&&task.status==='doing'?'strong':'span',{},title),h('small',{},value)))
  })
  el('sources').replaceChildren()
  el('ranking').textContent=report?'Сходство вопроса с фрагментами по смыслу. Выбор также учитывает совпадения слов.':'Здесь появятся фрагменты, которые Nano передаст модели.'
  for(const [i,s] of (report?.sources||[]).entries()){
    el('sources').append(h('details',{open:i===0},
      h('summary',{},s.title),h('small',{},'Версия '+s.version+' · Косинусное сходство '+s.cosine),
      h('meter',{min:0,max:1,value:Math.max(0,s.cosine)}),h('p',{},s.body),
      !key&&h('a',{href:base+'/o/'+s.id,target:'_blank',rel:'noopener'},'Документ в проекте ↗')))
  }
  el('models').textContent=report?'Nano · '+report.engine+' → '+report.model+' · SQLite':''
}
async function request(body){
  const response=await fetch('/infobot',{method:'POST',headers:{'Content-Type':'application/json','X-Chat-Key':key},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)})
  const result=await response.json()
  if(!response.ok)throw Error(result.error.message)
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
    graph=knowledgeGraph({items,initialId:task?.id??data.nodeId,open})
    body.replaceChildren(graph.root)
    if(report)body.append(evidence(report,key?null:open))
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
      selected=t.id
      draw()
      el('overview').close()
    }},statuses[t.status]+' · '+t.title)))
    el('materials').replaceChildren(...info.docs.map(d=>h('details',{},h('summary',{},d.title+' · v'+d.version),h('p',{},d.body),
      data.indexes.some(j=>j.materialId===d.id)&&h('button',{onclick:()=>{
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
  el('ingest').hidden=!job
  ready=!job
  if(job){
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
      'Для актуальной версии выберите поиск по всему проекту.'
    el('askNote').hidden=!ready
  }
  field.placeholder=job?'Спросите по материалу «'+job.title+'»…':'Спросите о материалах проекта…'
  el('examples').hidden=!!job
  submit.disabled=sending||!ready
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
    el('name').textContent=data.name
    if(body.question){
      selected=data.submitted
      field.value=''
      retry=null
    }
    const index=data.indexes.find(t=>t.id===data.submitted)
    const previous=index?.materialId||focusNote.value||watched
    if(!data.tasks.some(t=>t.id===selected))selected=data.tasks[0]?.id
    history.replaceChildren(...data.tasks.map(t=>new Option(statuses[t.status]+' · '+t.title,t.id)))
    focusNote.replaceChildren(new Option('Весь проект',''),...data.indexes.map(t=>new Option(t.title,t.materialId)))
    if(previous&&data.indexes.some(t=>t.materialId===previous))focusNote.value=previous
    watched=focusNote.value
    draw()
    indexing()
    el('addNote').disabled=false
    el('showGraph').disabled=false
    return true
  }catch(e){
    el(body.material?'noteError':'error').textContent=e.message
    return false
  }finally{if(generation===revision)refresh()}
}
focusNote.onchange=()=>{
  watched=focusNote.value
  indexing()
  if(ready)field.focus()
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
history.onchange=()=>{selected=history.value;draw()}
form.onsubmit=async e=>{
  e.preventDefault()
  const question=field.value.trim()
  if(!question||sending||!ready)return
  sending=true
  submit.disabled=field.disabled=true
  const materialId=focusNote.value||undefined
  if(retry?.question!==question||retry.materialId!==materialId)retry={question,materialId,requestId:crypto.randomUUID()}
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
