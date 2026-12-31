-- Append optional fields without reordering or overwriting project extensions.
with additions(kind, fields) as (values
 ('task', '{"contextTail": {"type": "text", "label": "Контекст возникновения", "description": "Почему это возникло именно тогда. До 800 символов. Для заметок только при значимых обстоятельствах."}, "planConfidence": {"type": "enum", "label": "Уверенность в соответствии плану", "options": [{"value": "high", "label": "Высокая"}, {"value": "medium", "label": "Средняя"}, {"value": "low", "label": "Низкая"}]}, "planBasis": {"type": "text", "label": "Основание оценки", "description": "Цель или решение, дата или ID и причина оценки. До 400 символов."}}'::json),
 ('note', '{"contextTail": {"type": "text", "label": "Контекст возникновения", "description": "Почему это возникло именно тогда. До 800 символов. Для заметок только при значимых обстоятельствах."}}'::json)
)
update schemas s set version=s.version+1,
 definition=(select json_object_agg(k, case when k='fields' then
   (select json_object_agg(field, spec) from (
     select * from json_each(v)
     union all select * from json_each(a.fields) extra where v->extra.key is null
   ) f(field,spec))
   else v end) from json_each(s.definition) d(k,v))
from additions a where s.type=a.kind and exists
 (select 1 from json_each(a.fields) extra where s.definition->'fields'->extra.key is null);
