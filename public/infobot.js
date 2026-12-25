import { h } from '/ui.js'

const el=id=>document.getElementById(id)
const key=location.hash.slice(1)
const form=document.querySelector('form')
const field=form.querySelector('textarea')
const submit=form.querySelector('button')
const history=el('history')
let data, timer, sending=false, selected, retry
const statuses={todo:'В очереди',doing:'В работе',blocked:'Остановлено',done:'Готово'}
const date=value=>new Date(value).toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})
function draw(){
  const task=data.tasks.find(t=>t.id===selected)||data.tasks[0]
  if(!task){
    el('answer').textContent='Задайте первый вопрос по проекту.'
    return
  }
  selected=task.id
  history.value=selected
  let report
  if(task.status==='done'){
    try{report=JSON.parse(task.result)}catch{report=null}
  }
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
    el('materials').replaceChildren(...info.docs.map(d=>h('details',{},h('summary',{},d.title+' · v'+d.version),h('p',{},d.body))))
    el('overview').showModal()
  }catch(e){el('error').textContent=e.message}
}
async function load(body={}){
  clearTimeout(timer)
  try{
    const result=await request(body)
    data=result
    el('error').textContent=''
    el('name').textContent=data.name
    if(body.question){
      selected=data.tasks.find(t=>t.title===body.question)?.id
      field.value=''
      retry=null
    }
    history.replaceChildren(...data.tasks.map(t=>new Option(statuses[t.status]+' · '+t.title,t.id)))
    draw()
  }catch(e){el('error').textContent=e.message}
  finally{
    submit.disabled=!data
    const pending=data?.tasks.some(t=>['todo','doing'].includes(t.status))
    timer=setTimeout(()=>{if(!document.hidden&&!sending)load()},pending?3000:30000)
  }
}
history.onchange=()=>{selected=history.value;draw()}
form.onsubmit=async e=>{
  e.preventDefault()
  const question=field.value.trim()
  if(!question||sending)return
  sending=true
  submit.disabled=field.disabled=true
  if(retry?.question!==question)retry={question,requestId:crypto.randomUUID()}
  await load(retry)
  sending=field.disabled=false
}
field.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();form.requestSubmit()}}
for(const q of ['Кто проверяет монтаж?','Кто и когда делает резервную копию?','Сколько места нужно для 18 лекций?','Как оформить афишу?']){
  el('examples').append(h('button',{onclick:()=>{field.value=q;field.focus()}},q))
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!sending)load()})
load()
