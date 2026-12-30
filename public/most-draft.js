// The fragment stays local until this browser requests a preview. Never submit on navigation.
const button = document.querySelector('button');
const status = document.querySelector('[role=status]');
const params = new URLSearchParams(location.hash.slice(1));
const draft = Object.fromEntries(params);
const endpoint = location.pathname + location.search;
history.replaceState(null, '', endpoint);
const labels = {title:'Заголовок', description:'Описание', result:'Результат', body:'Текст', status:'Статус', dueDate:'Срок'};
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
  const {actor,type,current,change} = await send('preview');
  document.querySelector('#actor').textContent = actor.name+' · '+actor.author+' · '+(actor.role==='owner'?'Владелец':'Участник');
  document.querySelector('h1').textContent = (current?'Изменить ':'Создать ')+(type==='task'?'задачу':'заметку');
  if (current) field('Карточка · версия '+draft.version,current);
  if (change.title) field(labels.title,change.title);
  for (const [key,value] of Object.entries(change.fields)) field(labels[key],key==='status'?statuses[value]:value);
  status.textContent = current?'Указанные поля будут заменены целиком.':'После сохранения запись увидит команда.';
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
