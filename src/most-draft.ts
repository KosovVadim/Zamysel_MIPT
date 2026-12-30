import { z } from 'zod';
import { sha } from './access.ts';
import type { App } from './app.ts';
import { Fault, operation } from './contract.ts';
import type { Sql } from './db.ts';

export function draftGuide(path: string, user: { pairingId: string; role: string }) {
  const prefix = path+'?draft='+user.pairingId+'#';
  return '<h2>Черновик для подтверждения</h2><p>Роль: '+user.role+'. Только по просьбе пользователя дай ему ссылку «Проверить в Замысле». '+
    'Не открывай её сам. Не добавляй ключи доступа. Не сообщай об успешной записи до сохранения.</p>'+
    '<p>Начало ссылки: <code>'+prefix+'</code> После # укажи type=note&amp;title=Заголовок&amp;text=Текст или type=task&amp;title=Задача. '+
    'Кодируй значения как URL-параметры. Для задачи доступны text (описание), result, status (todo, doing, blocked, done), dueDate (ГГГГ-ММ-ДД). '+
    'Для правки добавь id и version из карточки и передай только изменяемые поля. Текст заменяется целиком. Один черновик на ссылку.</p>';
}

export const draft = z.strictObject({
  type:z.enum(['task','note']), title:z.string().trim().min(1).max(300).optional(),
  id:z.uuid().optional(), version:z.string().regex(/^[1-9]\d{0,8}$/).optional(),
  text:z.string().min(1).max(6000).optional(), result:z.string().min(1).max(6000).optional(),
  status:z.enum(['todo','doing','blocked','done']).optional(), dueDate:z.iso.date().optional()
});
const input = z.strictObject({action:z.enum(['preview','save']), draft});
const invalid = () => new Fault(422,'VALIDATION','Проверьте поля черновика и версию карточки.');

export async function mostDraft(app: App, project: string, session: string | undefined, pairing: string, body: unknown, trace: string) {
  const userId = await app.access.sessionUser(session);
  const ctx = {userId, channel:'web' as const};
  const parsed = input.safeParse(body);
  if (!parsed.success || !z.uuid().safeParse(pairing).success) throw invalid();
  const {action, draft:d} = parsed.data;
  const {type,id,version} = d;
  const {change,op} = draftOperation(d,pairing);

  // A pairing ID is a public reference. Only the original approving session can save.
  const check = async (sql: Sql, lock: boolean) => {
    const [row] = await sql.query(
      `select p.name, m.role, u.name as author from most_devices d
       join projects p on p.id=d.project_id
       join memberships m on m.id=d.member_id and m.project_id=p.id and m.removed_at is null
       join users u on u.id=m.user_id
       join sessions s on s.token_hash=d.session_hash and s.user_id=m.user_id
       where d.project_id=$1 and d.pairing_id=$2 and d.session_hash=$3 and m.user_id=$4
         and d.challenge_hash is null and d.activated_at is not null
         and d.expires_at>now() and s.expires_at>now() ${lock?'for share of d,s':''}`,
      [project,pairing,sha(session!),userId]);
    if (!row) throw new Fault(403,'PROJECT_SCOPE','Откройте ссылку в браузере, где подтвердили подключение. Если доступ истёк, подключитесь заново.');
    return row;
  };
  const actor = await check(app.db,false);
  const current = id ? await app.graph.get(ctx,project,id) : undefined;
  if (current && current.type !== type) throw invalid();
  if (action==='preview') {
    if (current && current.version !== Number(version)) throw new Fault(409,'CONFLICT','Карточка изменилась. Запросите новый черновик.');
    return {actor,type,current:current?.title,change};
  }
  const {results:[saved]} = await app.graph.mutate(ctx,project,[op],trace,async tx=>{await check(tx,true);});
  if (!saved.ok) throw new Fault(saved.status,saved.error.code,saved.error.message);
  return saved;
}

export function draftOperation(d: z.infer<typeof draft>, pairing: string) {
  const {type,id,version,title,text,...fields} = d;
  if (!!id !== !!version || (!id && !title) || (type==='note' && Object.keys(fields).length)) throw invalid();
  const values = {...fields,...(text ? {[type==='note'?'body':'description']:text} : {})};
  if (!title && !Object.keys(values).length) throw invalid();
  const change = {...(title ? {title} : {}), fields:values};
  const requestId = sha(JSON.stringify(['most-draft',pairing,d]));
  const op = operation.safeParse(id ? {requestId,op:'patch',objectId:id,baseVersion:Number(version),patch:change}
    : {requestId,op:'create',object:{type,...change}});
  if (!op.success) throw invalid();
  return {change,op:op.data};
}
