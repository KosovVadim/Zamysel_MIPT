-- Снимок схем для ранее созданных проектов. Не заменяем пользовательские поля и представления.
insert into schemas(project_id,type,version,definition)
select id, 'node', 1, $schema${
  "label": "Нода",
  "description": "Профиль исполнителя и его память",
  "ownerOnly": true,
  "relations": {
    "context": {
      "label": "Материалы",
      "to": [
        "*"
      ]
    }
  },
  "fields": {
    "state": {
      "type": "enum",
      "label": "Состояние",
      "default": "active",
      "required": true,
      "options": [
        {
          "value": "active",
          "label": "Активна"
        },
        {
          "value": "paused",
          "label": "На паузе"
        }
      ]
    },
    "purpose": {
      "type": "text",
      "label": "Назначение"
    },
    "agent": {
      "type": "text",
      "label": "Агент",
      "description": "Например, Codex или Claude Code. Не указывайте пароли и ключи."
    },
    "model": {
      "type": "text",
      "label": "Модель"
    },
    "tools": {
      "type": "tags",
      "label": "Инструменты",
      "description": "Через запятую. Этот список описывает возможности подключённого клиента."
    },
    "keywords": {
      "type": "tags",
      "label": "Ключевые слова",
      "description": "Слова и фразы через запятую. Пустой список подходит для любых задач."
    },
    "instructions": {
      "type": "markdown",
      "label": "Инструкция"
    },
    "memory": {
      "type": "markdown",
      "label": "Память ноды"
    }
  }
}$schema$::json from projects on conflict do nothing;
insert into schemas(project_id,type,version,definition)
select id, 'node_template', 1, $schema${
  "label": "Шаблон ноды",
  "description": "Настройки для новых нод",
  "ownerOnly": true,
  "relations": {},
  "fields": {
    "purpose": {
      "type": "text",
      "label": "Назначение"
    },
    "agent": {
      "type": "text",
      "label": "Агент",
      "description": "Например, Codex или Claude Code. Не указывайте пароли и ключи."
    },
    "model": {
      "type": "text",
      "label": "Модель"
    },
    "tools": {
      "type": "tags",
      "label": "Инструменты",
      "description": "Через запятую. Этот список описывает возможности подключённого клиента."
    },
    "keywords": {
      "type": "tags",
      "label": "Ключевые слова",
      "description": "Слова и фразы через запятую. Пустой список подходит для любых задач."
    },
    "instructions": {
      "type": "markdown",
      "label": "Инструкция"
    }
  }
}$schema$::json from projects on conflict do nothing;
insert into schemas(project_id,type,version,definition)
select id, 'shared_context', 1, $schema${
  "label": "Общий контекст",
  "description": "Запись и её материалы доступны всем нодам проекта",
  "fields": {
    "body": {
      "type": "markdown",
      "label": "Текст"
    }
  },
  "relations": {
    "context": {
      "label": "Материалы",
      "to": [
        "*"
      ]
    }
  }
}$schema$::json from projects on conflict do nothing;
insert into views(project_id,id,position,definition)
select id, 'nodes', 10, '{"id":"nodes","title":"Ноды","layout":"catalog","types":["node"],"sort":"title"}'::json from projects on conflict do nothing;

-- Сохраняем порядок полей форм (jsonb сортирует ключи).
update schemas s set version = version + 1,
  definition = (select json_object_agg(k, case
    when k='fields' and not (v::jsonb ? 'result') then
      (select json_object_agg(key,value) from (
        select * from json_each(v) union all select 'result','{"type":"markdown","label":"Результат"}'::json
      ) f)
    when k='relations' and not (v::jsonb ? 'routed_to') then
      (select json_object_agg(key,value) from (
        select * from json_each(v) union all select 'routed_to','{"label":"Назначенная нода","to":["node"]}'::json
      ) r)
    else v end) from json_each(s.definition) as d(k,v))
where type = 'task' and (definition->'fields'->'result' is null or definition->'relations'->'routed_to' is null);

create unique index if not exists task_single_route on edges(from_id) where relation = 'routed_to';
