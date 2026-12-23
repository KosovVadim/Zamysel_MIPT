"use strict";
const STARTUP_PROMPT = "Работай с проектом через MCP «Замысел». При первом подключении прочитай guide и выбери проект через projects_list.\n\nПеред существенной работой вызови work_start. Прочитай свежий контекст, нужные skills и материалы через file_text. Для изменений команды используй sync до hasMore=false.\n\nДо финального ответа сохрани результат, блокеры и изменения задач через work_finish. Проверь saved=true. Если не сохранилось, сообщи. Админ также рассматривает расхождения и поддерживает общий контекст.\n\nЕсли клиент умеет запускать задачи по расписанию с доступом к MCP, согласуй со мной расписание и проверь пробный запуск. Не откладывай запись результатов до фонового запуска.";
const $=(s,r=document)=>r.querySelector(s);
const node=(tag,cls,str)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(str!==undefined)e.textContent=str;return e};
const icon=name=>{const e=document.createElementNS('http://www.w3.org/2000/svg','svg');e.setAttribute('class','icon');e.setAttribute('aria-hidden','true');const u=document.createElementNS(e.namespaceURI,'use');u.setAttribute('href','#i-'+name);e.append(u);return e};
const button=(str,cls,fn,ico)=>{const e=node('button',cls);e.type='button';if(ico)e.append(icon(ico));e.append(document.createTextNode(str));e.addEventListener('click',fn);return e};

let projects=[],project=null,screen=-1,selectedAgent=null,canCreate=false,dialogURLs=[],noticeTimer=0,pickedProjectId=null,loadGeneration=0,lastSnapshot='';
const fixed=['Канбан','Точка правды','Команда'],panels=[...document.querySelectorAll('.panel')],deck=$('.deck'),modal=$('#dialog');
const statuses=[['todo','К работе'],['doing','В работе'],['done','Готово']];
const report=message=>{let e;if(modal.open){e=$('.dialog-notice',modal);if(!e){e=node('p','dialog-notice');e.setAttribute('role','status');$('.dialog-body',modal).append(e);}}else e=$('.notice');e.textContent=message;e.hidden=false;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>e.hidden=true,6000);};
async function requestJson(url,options={},timeoutMs=12000){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
 try{
  const response=await fetch(url,{...options,signal:controller.signal});
  let data;try{data=await response.json();}catch(error){if(controller.signal.aborted)throw error;throw new Error('Сервер вернул неполный ответ. Повторите попытку.');}
  return {response,data};
 }catch(error){if(controller.signal.aborted)throw new Error('Сервер не ответил за '+(timeoutMs/1000)+' секунд. Проверьте соединение и повторите попытку.');if(error instanceof TypeError)throw new Error('Не удалось связаться с Замыслом. Проверьте соединение и повторите попытку.');throw error;}finally{clearTimeout(timer);}
}
async function api(path,body,{showLogin=true,timeoutMs}={}){const {response:r,data}=await requestJson('/ui/'+path,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)},timeoutMs);if(!r.ok){if(r.status===401&&showLogin)renderLogin();const error=new Error(data.message||'Запрос не выполнен');error.status=r.status;error.code=data.error;throw error;}return data;}
function ready(){const boot=$('#boot');if(boot)boot.hidden=true;$('.shell').hidden=false;if(window.zamyselReady)window.zamyselReady();}

function safe(fn){return (...args)=>{try{return Promise.resolve(fn(...args)).catch(e=>report(e.message));}catch(e){report(e.message);}};}
function intro(title,sub,kicker,summary){const h=node('div','intro');if(kicker)h.append(node('p','eyebrow',kicker));h.append(node('h1','headline',title));if(sub)h.append(node('p','lede',sub));if(summary)h.append(summary);return h}
function row(title,meta,ico,fn){const e=button('','plain file-row',fn);const box=node('span');box.append(node('strong','',title),node('span','row-meta',meta));const arrow=icon('right');arrow.classList.add('end-icon');e.append(icon(ico),box,arrow);return e}
function sectionHead(title,right){const e=node('div','sect-head');e.append(node('h2','',title));if(right)e.append(right);return e}
function readableCount(n,forms){return n+' '+(n%100>=11&&n%100<=14?forms[2]:n%10===1?forms[0]:n%10>=2&&n%10<=4?forms[1]:forms[2])}
function metaForFile(file){const extension=file.name.includes('.')?file.name.split('.').pop().toUpperCase():'ФАЙЛ';if(!file.size)return extension;const units=file.size<1024?file.size+' Б':file.size<1024*1024?Math.ceil(file.size/1024)+' КБ':(file.size/1024/1024).toLocaleString('ru',{maximumFractionDigits:1})+' МБ';return extension+' · '+units}
function openDialog(title){dialogURLs.forEach(URL.revokeObjectURL);dialogURLs=[];$('#dialog-title').textContent=title;const old=$('.dialog-body'),content=node('div','dialog-body');old.replaceWith(content);if(!modal.open)modal.showModal();return content}
$('.iconbtn',modal).addEventListener('click',()=>modal.close());modal.addEventListener('close',()=>{dialogURLs.forEach(URL.revokeObjectURL);dialogURLs=[]});
function urlFor(blob){const u=URL.createObjectURL(blob);dialogURLs.push(u);return u}

function markdown(text){
 const article=node('article','prose');let code=null,list=null;
 for(const line of text.split('\n')){
  if(line.startsWith('```')){if(code){code=null;}else{code=node('pre','raw');article.append(code);}list=null;continue;}
  if(code){code.textContent+=line+'\n';continue;}
  if(/^#{1,6} /.test(line)){const depth=line.match(/^#+/)[0].length;article.append(node(depth<3?'h2':'h3','',line.slice(depth+1)));list=null;}
  else if(/^[-*] /.test(line)){if(!list){list=node('ul');article.append(list);}list.append(node('li','',line.slice(2)));}
  else if(line.trim()){article.append(node('p','',line));list=null;}else list=null;
 }
 return article;
}
function taskDetail(t,a){const b=openDialog(t.title);b.append(node('p','sect-hint',a.name+' · '+(t.blocked?'Заблокирована':statuses.find(s=>s[0]===t.status)[1])),node('p','','ID: '+t.id),node('p','','Источник: agents/'+a.id+'.md'));}
async function refreshProject(p,{background=false}={}){
 const generation=++loadGeneration;
 const data=await api('snapshot?project='+encodeURIComponent(p.id),undefined,{showLogin:!background});
 if(generation!==loadGeneration||(background&&deferRefresh()))return null;
 const agents=data.members.map(a=>({id:a.id,name:a.name+(a.revoked?' · доступ отозван':''),role:a.role,revoked:a.revoked,mcpConnected:a.mcpConnected,hasUpdates:a.hasUpdates,body:data.documents.find(d=>d.path==='agents/'+a.id+'.md')?.body||'',tasks:[]}));
 for(const [status,tasks] of Object.entries(data.tasks))for(const t of tasks){const a=agents.find(a=>a.id===t.owner);if(a)a.tasks.push({...t,status:status==='blocked'?'todo':status,blocked:status==='blocked'});}
 const invitations=data.invitations??[];
 const next={...p,selfId:data.selfId,invitations,agents,role:data.role,mcpConnected:data.mcpConnected,context:data.documents.find(d=>d.path==='context.md')?.body||'',files:data.files.filter(f=>f.path.startsWith('files/')||f.path.startsWith('skills/')).map(f=>({...f,name:f.path.split('/').pop(),text:data.documents.find(d=>d.path===f.path)?.body}))};
 const signature=JSON.stringify(next);const changed=signature!==lastSnapshot;lastSnapshot=signature;project=next;return changed;
}
async function openProject(p){if(await refreshProject(p)===null)return;selectedAgent=project.selfId??project.agents[0]?.id;screen=-1;go(0,{focus:true});}
async function loadProjects(){if(new URLSearchParams(location.hash.slice(1)).has('invite'))return renderInvitation();if(new URLSearchParams(location.search).has('oauth_request'))return renderOAuth();const data=await api('projects');projects=data.projects;canCreate=data.canCreate;go(-1,{force:true});}
function renderLogin(){
 project=null;screen=-1;panels.forEach((p,i)=>p.hidden=i!==0);$('.bottom').hidden=true;$('.top-back').hidden=true;$('.top-project').textContent='';
 const frame=node('div','frame project-list auth-frame');frame.append(intro('Замысел'));const body=node('div','panel-body');body.append(node('p','prose','Введите одноразовый код входа, выданный оператором.'));
 const form=node('form','dialog-body'),label=node('label','','Код входа'),input=node('input');input.id='login-code';label.htmlFor=input.id;input.required=true;input.autocomplete='one-time-code';input.type='password';input.maxLength=43;const submit=node('button','dialog-submit','Войти');submit.type='submit';form.append(label,input,submit);form.addEventListener('submit',safe(async e=>{e.preventDefault();submit.disabled=true;try{await api('login',{code:input.value.trim()});input.value='';await loadProjects();}finally{submit.disabled=false;}}));body.append(form);frame.append(body);panels[0].replaceChildren(frame);
}
function renderProjects(panel){const frame=node('div','frame project-list');frame.append(intro('Проекты'));const content=node('div','panel-body');const actions=node('div');if(canCreate)actions.append(button('Создать проект','plain action',createProject,'plus'),button('Доступ агента','plain action',safe(ownerConnections)));actions.append(button('Выйти','plain action',safe(async()=>{await api('logout',{});renderLogin();})));content.append(sectionHead('Доступные проекты',actions));for(const p of projects)content.append(row(p.name,p.role==='admin'?'Администратор':'Участник','folder',safe(()=>openProject(p))));if(!projects.length)content.append(node('p','empty','Доступных проектов пока нет.'));frame.append(content);panel.replaceChildren(frame);}
async function ownerConnections(){
 const {connections}=await api('owner-connections');
 const content=openDialog('Доступ агента владельца');
 if(!connections.length){content.append(node('p','','Подключений владельца пока нет.'));return;}
 for(const connection of connections){
  const row=node('section','invitation-row');
  row.append(node('h3','',connection.name),button('Отозвать доступ','plain action',()=>{
   const confirm=openDialog('Отозвать доступ владельца?');
   confirm.append(node('p','','Агент '+connection.name+' потеряет доступ ко всем проектам, выданный этим подключением.'),
    button('Отозвать','dialog-submit',safe(async()=>{
     await api('owner-connections',{id:connection.id});
     await ownerConnections();
     report('Доступ отозван');
    })),button('Отмена','plain action',safe(ownerConnections)));
  }));
  content.append(row);
 }
}
function createProject(){const body=openDialog('Новый проект'),form=node('form'),label=node('label','','Название проекта'),input=node('input');input.id='project-name';label.htmlFor=input.id;input.required=true;input.maxLength=75;const submit=node('button','dialog-submit','Создать');submit.type='submit';form.append(label,input,submit);body.append(form);input.focus();form.addEventListener('submit',safe(async e=>{e.preventDefault();submit.disabled=true;try{const p=await api('projects',{name:input.value});projects.push(p);modal.close();await openProject(p);}finally{submit.disabled=false;}}));}
function renderBoard(panel){const all=project.agents.flatMap(a=>a.tasks.map(t=>({...t,agent:a})));const frame=node('div','frame board-frame');frame.append(node('h1','visually-hidden','Канбан'));const board=node('div','board panel-body');
if(project.role==='member'&&!project.mcpConnected){
 const setup=node('section','mcp-setup');
 setup.append(node('h2','','Подключите агента'),node('p','','Вход в проект уже открыт. Чтобы агент читал материалы и сохранял результаты, подключите Замысел в ChatGPT.'),button('Подключить ChatGPT','plain action',connectChatGPT));
 frame.append(setup);
}

statuses.forEach(([key,label])=>{const tasks=all.filter(t=>t.status===key);const lane=node('section','lane');const header=node('h2','lane-title');header.append(node('span','dot '+key),document.createTextNode(label),node('span','count mono',tasks.length));lane.append(header);
if(!tasks.length)lane.append(node('p','empty','Пока нет задач'));
else{const list=node('ul','rows');for(const t of tasks){const li=node('li');const b=button('','plain task',()=>taskDetail(t,t.agent));const arrow=icon('right');b.append(node('strong','',t.title),node('span','row-meta',t.agent.name),arrow);li.append(b);list.append(li)}lane.append(list)}board.append(lane)});frame.append(board);panel.replaceChildren(frame)}

function renderTruth(panel){const frame=node('div','frame');frame.append(intro('Точка правды',null,project.name));const split=node('div','split panel-body'),canon=node('section'),files=node('section');canon.append(sectionHead('Общий контекст',node('span','sect-hint','context.md')),project.context?markdown(project.context):node('p','empty','Админ-агент ещё не записал общий контекст.'));
 const upload=project.role==='admin'?button('Загрузить','plain action',()=>{pickedProjectId=project.id;$('#uploads').click();},'plus'):null;
 files.append(sectionHead('Документы',upload));for(const f of project.files)files.append(row(f.name,f.path,'doc',safe(()=>openFile(f))));if(!project.files.length)files.append(node('p','empty','Документов пока нет.'));files.append(node('p','small-note','Материалы проекта. Утверждённые решения — в общем контексте.'));split.append(canon,files);frame.append(split);panel.replaceChildren(frame);}
async function openFile(f){const id=project.id,body=openDialog(f.name);let file;
 if(f.kind==='markdown')file=new Blob([f.text||''],{type:'text/plain'});
 else{const grant=await api('attachment',{project:id,action:'read',path:f.path});const r=await fetch(grant.url,{headers:{Authorization:'Bearer '+grant.transferToken},credentials:'omit',redirect:'error'});if(!r.ok)throw new Error('Файл недоступен или доступ отозван');file=await r.blob();}
 if(!body.isConnected||!modal.open)return;
 if(file.type==='application/pdf'){const view=node('iframe','doc-preview');view.title=f.name;view.setAttribute('sandbox','');view.src=urlFor(file);body.append(view);}
 else if(['image/png','image/jpeg','image/webp','image/gif','image/avif'].includes(file.type)){const img=node('img','doc-preview');img.alt=f.name;img.src=urlFor(file);body.append(img);}
 else if(file.type.startsWith('text/')||f.kind==='markdown'){body.append(node('pre','raw',await file.slice(0,65536).text()));}
 const link=node('a','dialog-download','Скачать файл');link.href=urlFor(file);link.download=f.name;body.append(link);
}
function renderTeam(panel){const frame=node('div','frame');frame.append(intro('Команда',readableCount(project.agents.length,['агент','агента','агентов']),project.name));const split=node('div','split team-grid panel-body');const list=node('section');const reading=node('section','agent-reading');reading.tabIndex=-1;
const tools=node('div','team-tools');if(project.role==='admin')tools.append(button('Пригласить участника','plain action',()=>inviteMember(),'plus'));tools.append(button('Подключить ChatGPT','plain action',connectChatGPT));list.append(sectionHead('Агенты'),tools);
const pending=(project.invitations||[]).filter(i=>['pending','expired'].includes(i.status));if(pending.length)list.append(node('h3','list-caption','Приглашения'));for(const invitation of pending){const box=node('div','invitation-row');box.append(node('strong','',invitation.name),node('p','row-meta',invitation.status==='pending'?'Ожидает входа':'Срок ссылки истёк'));const controls=node('div','inline-actions');controls.append(button('Новая ссылка','plain action',()=>inviteMember({action:'renew',id:invitation.id})));controls.append(button('Отменить','plain action',safe(async()=>{await api('invitations',{project:project.id,action:'revoke',id:invitation.id});await refreshTeam();})));box.append(controls);list.append(box);}if(pending.length)list.append(node('h3','list-caption','Участники'));const selected=project.agents.find(x=>x.id===selectedAgent)||project.agents[0];const agentRows=new Map();
for(const a of project.agents){
 const meta=a.revoked?'Доступ отозван':a.role==='admin'?'Администратор':
  (a.mcpConnected?'MCP подключён':'OAuth не подключён')+' · '+(a.hasUpdates?'Есть записи':'Записей пока нет');
 const b=row(a.name,meta,'doc',()=>{
  if(selectedAgent!==a.id){selectedAgent=a.id;for(const [id,entry] of agentRows){if(id===a.id)entry.setAttribute('aria-current','true');else entry.removeAttribute('aria-current')}renderAgentReading(reading,a)}
  if(matchMedia('(max-width: 595px)').matches){reading.focus({preventScroll:true});reading.scrollIntoView({block:'start',behavior:'instant'})}
});if(selected?.id===a.id)b.setAttribute('aria-current','true');agentRows.set(a.id,b);list.append(b)}
if(!selected)list.append(node('p','empty','Агентов пока нет.'));
renderAgentReading(reading,selected);split.append(list,reading);frame.append(split);panel.replaceChildren(frame)}

function renderAgentReading(reading,a){reading.replaceChildren();if(!a){reading.append(node('p','empty','Агентов пока нет.'));return;}const source=node('span','sect-hint','agents/'+a.id+'.md');source.title=source.textContent;const head=sectionHead('Личный файл',source);head.classList.add('reading-head');reading.append(head,node('h2','reading-title',a.name));reading.append(markdown(a.body.replace(/^```json tasks\s*\n[\s\S]*?^```\s*$/gm,'')));const raw=node('details','raw-toggle');raw.append(node('summary','','Посмотреть .md'),node('pre','raw',a.body));reading.append(raw);if(project.role==='admin'&&a.role==='member'&&!a.revoked){const controls=node('div','member-controls');controls.append(button('Новая ссылка для входа','plain action',()=>inviteMember({action:'create',memberId:a.id})),button('Отозвать доступ','plain action',()=>confirmRevoke(a)));reading.append(controls);}}
function go(index,{focus=false,force=false}={}){if(index< -1||index>2||(!force&&index===screen))return;const prev=screen;screen=index;const panel=panels[index+1];panels.forEach(p=>p.hidden=p!==panel);[renderProjects,renderBoard,renderTruth,renderTeam][index+1](panel);if(index>=0&&prev>=0&&index!==prev)panel.firstElementChild.classList.add(index>prev?'flip-down':'flip-up');panel.scrollTop=0;$('.top-back').hidden=index===-1;$('.top-project').textContent=index===-1?'':project.name;$('.bottom').hidden=index===-1;const nav=$('.nav');nav.hidden=index===-1;nav.replaceChildren();if(index!==-1)fixed.forEach((label,i)=>{const el=button(label,'plain',()=>go(i,{focus:true}));if(i===index)el.setAttribute('aria-current','true');nav.append(el);});document.title=(index===-1?'Проекты':fixed[index])+' — Замысел';if(focus){const h=$('h1',panel);h.tabIndex=-1;h.focus({preventScroll:true});}}
$('.top-back').addEventListener('click',safe(async()=>{loadGeneration++;await loadProjects();}));
$('#uploads').addEventListener('change',safe(async ev=>{const files=[...ev.currentTarget.files],id=pickedProjectId;ev.currentTarget.value='';if(!files.length)return;for(const file of files){if(!file.size||file.size>26214400)throw new Error('Размер файла должен быть от 1 байта до 25 МБ');const path='files/'+file.name;if(project.files.some(f=>f.path===path))throw new Error('Документ с таким именем уже существует');const mime=file.type||'application/octet-stream';const grant=await api('attachment',{project:id,action:'begin_upload',path,size:file.size,mime,expectedVersion:0});const r=await fetch(grant.url,{method:'PUT',headers:{Authorization:'Bearer '+grant.transferToken,'Content-Type':mime},body:file,credentials:'omit',redirect:'error'});if(!r.ok)throw new Error('Загрузка не удалась');await api('attachment',{project:id,action:'commit',ticket:grant.ticket});}if(project?.id===id){await refreshProject(project);if(screen===1){const pane=panels[2],top=pane.scrollTop;renderTruth(pane);pane.scrollTop=top;}}report('Документы загружены');}));
const pressedPointers=new Set();
let lastRelease=-Infinity, refreshing=false;
document.addEventListener('pointerdown',event=>pressedPointers.add(event.pointerId),true);
function releasePointer(event){pressedPointers.delete(event.pointerId);lastRelease=performance.now();}
document.addEventListener('pointerup',releasePointer,true);
document.addEventListener('pointercancel',releasePointer,true);
window.addEventListener('blur',()=>pressedPointers.clear());
function deferRefresh(){
 return !project||screen<0||modal.open||document.hidden||pressedPointers.size>0||performance.now()-lastRelease<350;
}
async function refreshVisible(){
 if(refreshing||deferRefresh())return;
 refreshing=true;
 try{
  if(!await refreshProject(project,{background:true}))return;
  const panel=panels[screen+1],top=panel.scrollTop,raw=$('details',panel)?.open;
  [renderBoard,renderTruth,renderTeam][screen](panel);
  if(raw&&$('details',panel))$('details',panel).open=true;
  panel.scrollTop=top;
 }catch{
  // A background sync can wait for the next turn. Foreground actions report their own errors.
 }finally{refreshing=false;}
}
setInterval(refreshVisible,10000);
window.addEventListener('focus',refreshVisible);
let wheelStamp=0, wheelTotal=0, lockUntil=0, wheelDir=0;
function canScroll(el,dy){return dy>0?el.scrollHeight-el.clientHeight-el.scrollTop>2:el.scrollTop>2}
window.addEventListener('wheel',e=>{if(screen<0||e.ctrlKey||modal.open||Math.abs(e.deltaY)<=Math.abs(e.deltaX)||!e.deltaY)return;const dy=e.deltaY, dir=Math.sign(dy), now=performance.now();if(now<lockUntil){e.preventDefault();return}
const raw=e.target.closest?.('.raw');if(raw&&canScroll(raw,dy)||canScroll(panels[screen+1],dy)){wheelTotal=0;return}if(screen+dir<0||screen+dir>2)return;e.preventDefault();if(now-wheelStamp>180||dir!==wheelDir)wheelTotal=0;wheelStamp=now;wheelDir=dir;wheelTotal+=Math.abs(dy)*(e.deltaMode===1?16:e.deltaMode===2?70:1);if(wheelTotal<18)return;wheelTotal=0;lockUntil=now+360;go(screen+dir)}, {passive:false});
document.addEventListener('keydown',e=>{if(screen<0||modal.open||e.defaultPrevented||e.ctrlKey||e.altKey||e.metaKey||e.target.matches('input,textarea,select,[contenteditable]')||e.target.closest('.raw'))return;if(!['PageDown','PageUp','ArrowDown','ArrowUp'].includes(e.key))return;const dir=['PageDown','ArrowDown'].includes(e.key)?1:-1;if(screen+dir>=0&&screen+dir<=2&&!canScroll(panels[screen+1],dir)){e.preventDefault();go(screen+dir,{focus:true})}});
let touch=null;deck.addEventListener('touchstart',e=>{if(screen>=0&&!e.target.closest?.('button,a,input,textarea,select,summary'))touch={y:e.changedTouches[0].clientY,top:panels[screen+1].scrollTop}},{passive:true});deck.addEventListener('touchend',e=>{if(screen<0||!touch)return;const p=panels[screen+1],dy=touch.y-e.changedTouches[0].clientY;if(Math.abs(dy)>70&&Math.abs(p.scrollTop-touch.top)<3&&!canScroll(p,dy))go(screen+Math.sign(dy));touch=null},{passive:true});deck.addEventListener('touchcancel',()=>touch=null,{passive:true});
loadProjects().catch(e=>{renderLogin();if(e.status!==401)report(e.message);}).finally(ready);

async function oauthApi(path,body){const {response,data}=await requestJson('/oauth/'+path,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});if(!response.ok){if(response.status===401)renderLogin();const e=new Error(data.error_description||'Не удалось подключить приложение');e.status=response.status;throw e;}return data;}
async function renderOAuth(){
 const id=new URLSearchParams(location.search).get('oauth_request');const data=await oauthApi('consent-info?id='+encodeURIComponent(id));
 screen=-1;panels.forEach((p,i)=>p.hidden=i!==0);$('.bottom').hidden=true;$('.top-back').hidden=true;
 const frame=node('div','frame project-list oauth-frame');frame.append(intro('Подключить приложение'));const content=node('div','panel-body oauth-content');
 content.append(node('p','prose',data.name+' запрашивает доступ к проекту.'),node('p','sect-hint','Адрес возврата: '+data.redirectOrigin));
 content.append(node('p','prose','Приложение сможет читать данные проекта и выполнять действия с вашими текущими правами. Подключайте только приложение, которому доверяете.'));
 const form=node('form','dialog-body'),label=node('label','','Уровень доступа'),select=node('select');select.id='oauth-project';label.htmlFor=select.id;
 for(const p of data.projects){const opt=node('option','',p.name+' · '+(p.role==='admin'?'Администратор':'Участник'));opt.value=p.id;select.append(opt);}
 if(data.canGrantOwner){
  if(!data.projects.length){const placeholder=node('option','','Выберите доступ');placeholder.value='';select.append(placeholder);}
  const owner=node('option','','Владелец · все доступные проекты');owner.value='owner';select.append(owner);
 }
 form.append(label,select);
 const confirmation=node('label','owner-confirmation');
 const confirm=node('input');confirm.type='checkbox';
 confirmation.append(confirm,document.createTextNode('Разрешаю этому приложению создавать проекты и управлять моими проектами, файлами и приглашениями.'));
 form.append(confirmation);
 const allow=node('button','dialog-submit','Разрешить доступ');allow.type='submit';form.append(allow);
 function updateConsent(){const owner=select.value==='owner';confirmation.hidden=!owner;confirm.required=owner;allow.disabled=!select.value||(owner&&!confirm.checked);}
 select.addEventListener('change',()=>{confirm.checked=false;updateConsent();});confirm.addEventListener('change',updateConsent);updateConsent();
 if(!data.projects.length&&!data.canGrantOwner)content.append(node('p','empty','У вас пока нет доступных проектов.'));
 form.addEventListener('submit',safe(async e=>{e.preventDefault();allow.disabled=true;try{const result=await oauthApi('consent',{id,project:select.value,approve:true,confirmOwner:confirm.checked});location.assign(result.redirect);}finally{updateConsent();}}));
 form.append(button('Отмена','plain action',safe(async()=>{const result=await oauthApi('consent',{id,approve:false});location.assign(result.redirect);})));content.append(form);frame.append(content);panels[0].replaceChildren(frame);
}

async function refreshTeam(){const id=project.id,top=panels[3].scrollTop,raw=$('.agent-reading details',panels[3])?.open;await refreshProject(project);if(project?.id!==id||screen!==2)return;renderTeam(panels[3]);if(raw&&$('.agent-reading details',panels[3]))$('.agent-reading details',panels[3]).open=true;panels[3].scrollTop=top;}
function copyAction(label,input,message){const control=button(label,'dialog-submit copy-action',safe(async()=>{if(await copyText(input)){control.textContent='Скопировано';report(message);setTimeout(()=>{control.textContent=label;},2200);}}));return control;}
function connectChatGPT(){
 const body=openDialog('Подключить ChatGPT'),connection=node('section','connection-step');
 connection.append(node('h3','','1. Подключите сервер'),node('p','','Добавьте Custom MCP в ChatGPT и выберите OAuth. Client ID и Client Secret оставьте пустыми. Участники выбирают проект. Владелец может выбрать «Владелец · все доступные проекты» и подтвердить расширенный доступ.'));
 const input=node('input');input.readOnly=true;input.value=location.origin+'/mcp';input.setAttribute('aria-label','Адрес MCP');connection.append(input,copyAction('Скопировать адрес',input,'Адрес скопирован'));
 const startup=node('section','connection-step'),label=node('label','prompt-title','2. Стартовый промпт');label.htmlFor='startup-prompt';
 const prompt=node('textarea','startup-prompt');prompt.id='startup-prompt';prompt.setAttribute('aria-label','Стартовый промпт');prompt.readOnly=true;prompt.rows=7;prompt.value=STARTUP_PROMPT;
 startup.append(label,node('p','','После подключения отправьте этот текст своему агенту.'),prompt,copyAction('Скопировать промпт',prompt,'Промпт скопирован'));body.append(connection,startup);
}
async function copyText(input){try{await navigator.clipboard.writeText(input.value);return true;}catch{input.focus();input.select();if(document.execCommand('copy'))return true;report('Выделенный текст можно скопировать вручную');return false;}}
function showInvitation(result){
 const body=openDialog('Приглашение: '+result.name);
 body.append(node('p','','Отправьте эту ссылку участнику. Она одноразовая и действует 48 часов. Доступ даёт сама ссылка.'));
 const input=node('input');input.readOnly=true;input.value=result.url;
 input.setAttribute('aria-label','Ссылка приглашения');
 body.append(input,copyAction('Скопировать ссылку',input,'Ссылка скопирована'),
  node('p','sect-hint','Действует до '+new Date(result.expiresAt).toLocaleString('ru-RU')));
}
const inviteRequests=new Map();
function inviteMember(action={action:'create'}){
 const projectId=project.id;
 const needsName=!action.id&&!action.memberId;
 const body=openDialog(needsName?'Пригласить участника':'Новая ссылка для входа');
 const form=node('form'),input=node('input');
 const submit=node('button','dialog-submit','Создать ссылку');
 const status=node('p','invite-status');status.setAttribute('role','status');
 submit.type='submit';
 if(needsName){
  const label=node('label','','Имя участника');
  input.id='invite-name';label.htmlFor=input.id;input.required=true;input.maxLength=120;input.autocomplete='name';
  form.append(label,input,node('p','small-note','Участник сможет читать проект и менять свой файл агента. Общий контекст и загрузка материалов остаются у администратора.'));
 }
 form.append(submit,status);body.append(form);
 if(needsName)input.focus();
 async function createLink(){
  if(submit.disabled)return;
  submit.disabled=true;input.disabled=true;
  submit.textContent='Создаём ссылку…';status.textContent='';
  const args=needsName?{...action,name:input.value.trim()}:action;
  const key=JSON.stringify([projectId,args]);
  try{
   if(!inviteRequests.has(key)){
    const bytes=crypto.getRandomValues(new Uint8Array(32));
    inviteRequests.set(key,Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join(''));
   }
   const result=await api('invitations',{project:projectId,...args,requestKey:inviteRequests.get(key)},{timeoutMs:30000});
   if(!modal.open||!body.isConnected)return;
   inviteRequests.delete(key);
   showInvitation(result);
   void refreshTeam().catch(()=>{});
  }catch(error){
   if(error.code==='INVITE_UNAVAILABLE')inviteRequests.delete(key);
   status.textContent=error.message;
   submit.textContent='Повторить попытку';
  }finally{submit.disabled=false;input.disabled=false;}
 }
 form.addEventListener('submit',event=>{event.preventDefault();void createLink();});
 if(!needsName)void createLink();
}
function confirmRevoke(a){const body=openDialog('Отозвать доступ?');body.append(node('p','','Участник '+a.name+' потеряет доступ к сайту и MCP. Его заметки сохранятся.'),button('Отозвать доступ','dialog-submit',safe(async()=>{await api('members',{project:project.id,action:'revoke',memberId:a.id});modal.close();await refreshTeam();report('Доступ отозван');})),button('Отмена','plain action',()=>modal.close()));}
async function renderInvitation(){
 const code=new URLSearchParams(location.hash.slice(1)).get('invite');screen=-1;project=null;panels.forEach((p,i)=>p.hidden=i!==0);$('.bottom').hidden=true;$('.top-back').hidden=true;$('.top-project').textContent='';
 const frame=node('div','frame invitation-entry');frame.append(intro('Приглашение в проект'));const body=node('div','panel-body');frame.append(body);panels[0].replaceChildren(frame);
 try{const info=await api('invite-info',{code});body.append(node('h2','reading-title',info.projectName),node('p','','Вас пригласили как '+info.name+'.'));
 if(info.status==='used'&&!info.alreadyJoined&&!info.canResume){body.append(node('p','empty','Вход по этой ссылке уже был начат. Если проект не открылся, попросите администратора выдать новую ссылку для входа.'));return;}
 body.append(node('p','small-note','Вы войдёте с правами участника: чтение проекта и работа со своим файлом агента.'));
 const status=node('p','empty');status.setAttribute('role','status');
 const join=button(info.alreadyJoined?'Открыть проект':info.canResume?'Завершить вход':'Присоединиться','dialog-submit',async()=>{
   join.disabled=true;
   status.textContent='Открываем проект…';
   try{
     if(!info.alreadyJoined&&!info.canResume)await api('invite-prepare',{code});
     const result=info.alreadyJoined?{projectId:info.projectId}:await api('invite-accept',{code});
     const data=await api('projects',undefined,{showLogin:false});
     projects=data.projects;
     canCreate=data.canCreate;
     await openProject(projects.find(p=>p.id===result.projectId));
     history.replaceState(null,'',location.pathname);
   }catch(error){
     status.textContent=error.status===401?'Не удалось завершить вход. Повторите попытку в этом браузере.':error.message;
   }finally{
     join.disabled=false;
   }
 });
 body.append(join,status);

 }catch(e){body.append(node('p','empty',e.message),button('Повторить попытку','dialog-submit',safe(renderInvitation)));}
}
