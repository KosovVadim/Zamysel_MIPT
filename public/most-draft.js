// The fragment stays local until this browser requests a preview. Never submit on navigation.
const button = document.querySelector('button');
const status = document.querySelector('[role=status]');
const params = new URLSearchParams(location.hash.slice(1));
let draft = Object.fromEntries(params);
const endpoint = location.pathname + location.search;
history.replaceState(null, '', endpoint);
const labels = {contextTail:'Контекст возникновения',planConfidence:'Уверенность в соответствии плану',planBasis:'Основание оценки',assigneeId:'ID исполнителя',title:'Заголовок', description:'Описание', result:'Результат', body:'Текст', status:'Статус', dueDate:'Срок'};
const statuses = {todo:'К работе', doing:'В работе', blocked:'Есть препятствие', done:'Готово'};

async function send(action) {
  const response = await fetch(endpoint, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action,draft})});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error.message);
  return data;
}

function field(label, value) {
  const term = document.createElement('dt'), detail = document.createElement('dd');
  term.textContent = label;
  detail.textContent = value;
  document.querySelector('dl').append(term,detail);
}

try {
  if (!params.size || params.size !== Object.keys(draft).length) throw new Error('Откройте полную ссылку из чата.');
  if (params.has('batch')) {
    if (params.size!==1) throw Error('Для пакета укажите только batch.');
    try { draft=JSON.parse(params.get('batch')); } catch { throw Error('Некорректный JSON в пакете.'); }
    if (!Array.isArray(draft)) throw Error('Нужен массив правок.');
  }
  const preview=await send('preview');
  const {actor}=preview;
  document.querySelector('#actor').textContent = actor.name+' · '+actor.author+' · '+(actor.role==='owner'?'Владелец':'Участник');
  const heading=document.querySelector('h1');
  if (preview.type==='file') {
    heading.textContent='Сохранить файл';
    field('Имя',preview.name);
    field('Содержимое',preview.text);
    status.textContent='Файл увидит команда.';
  } else {
    const items=preview.items || [preview];
    if (preview.items) heading.textContent='Проверить изменения ('+items.length+')';
    items.forEach(({type,current,version,change},i)=>{
      const action=(current?'Изменить ':'Создать ')+(type==='task'?'задачу':'заметку');
      if (preview.items) field('Правка '+(i+1),action);
      else heading.textContent=action;
      if (current) field('Карточка · версия '+version,current);
      if (change.title) field(labels.title,change.title);
      for (const [key,value] of Object.entries(change.fields)) field(labels[key],key==='status'?statuses[value]:value);
    });
    status.textContent=preview.items?'Все правки сохранятся вместе. Если возникнет конфликт, пакет будет отменён.':
      preview.current?'Указанные поля будут заменены целиком.':'После сохранения запись увидит команда.';
  }
  button.hidden = false;
  button.onclick = async () => {
    button.disabled = true;
    try {
      await send('save');
      button.hidden = true;
      status.textContent = 'Сохранено в проекте.';
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
    }
  };
} catch (error) {
  status.textContent = error.message;
}

// Another link from the same chat may reuse this tab with a new fragment.
window.addEventListener('hashchange',()=>{ if(location.hash) location.reload(); });
