import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';

export class Fault extends Error {
  constructor(public code: string, message: string, public details: Record<string, unknown> = {}, public status = 400) {
    super(message);
  }
}
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const newToken = () => `zam_${randomBytes(32).toString('base64url')}`;
export const TASK_EXAMPLE = '# Работа агента\n\n```json tasks\n{"tasks":[{"id":"T-1","title":"Подготовить решение","status":"todo"}]}\n```\n\n## Результаты\nПока нет.\n\n## Расхождения\nНет.\n';
export const AGENT_TEMPLATE = '# Работа агента\n\n```json tasks\n{"tasks":[]}\n```\n\n## Результаты\nПока нет.\n\n## Расхождения\nНет.\n';
export const taskSchema = z.object({
  id: z.string().min(1).max(80).regex(/^[A-Za-z0-9_-]+$/),
  title: z.string().trim().min(1).max(300),
  status: z.enum(['todo','doing','blocked','done']),
}).strict();
const tasksSchema = z.object({ tasks: z.array(taskSchema).max(200) }).strict();
export type Task = z.infer<typeof tasksSchema>['tasks'][number];

export function parseTasks(body: string): Task[] {
  // Exactly one reserved fence. All tasks live here; other prose is work notes.
  const openings = body.match(/^```json tasks\s*$/gm) ?? [];
  const matches = [...body.matchAll(/^```json tasks\s*\n([\s\S]*?)^```\s*$/gm)];
  if (openings.length !== 1 || matches.length !== 1) {
    throw new Fault('INVALID_TASKS', 'Нужен ровно один JSON-блок с открывающей строкой ```json tasks.');
  }
  let data: z.infer<typeof tasksSchema>;
  try { data = tasksSchema.parse(JSON.parse(matches[0][1])); }
  catch { throw new Fault('INVALID_TASKS', 'Невалидный JSON задач. Схема: {tasks:[{id,title,status:todo|doing|blocked|done}]}.'); }
  if (new Set(data.tasks.map(t => t.id)).size !== data.tasks.length) {
    throw new Fault('INVALID_TASKS', 'ID задач должны быть уникальны внутри файла.');
  }
  return data.tasks;
}
export function validateText(body: string): void {
  if (Buffer.byteLength(body, 'utf8') > 65536) throw new Fault('TOO_LARGE', 'Документ не может превышать 64 KiB.');
  if (body.includes('\u0000')) throw new Fault('INVALID_DOCUMENT', 'NUL не поддерживается.');
}
export function validatePath(path: string, kind?: 'files' | 'skills'): void {
  if (!/^(context\.md|agents\/[0-9a-f-]{36}\.md|skills\/[A-Za-z0-9][A-Za-z0-9_.-]{0,119}\.md|files\/[^/\\\x00-\x1f]{1,160})$/.test(path)
      || path.includes('..') || (kind && !path.startsWith(`${kind}/`))) {
    throw new Fault('INVALID_PATH', 'Допустимы context.md, agents/<UUID>.md, skills/<name>.md, files/<name>.');
  }
}
export function checkVersion(actual: number, expected: number): void {
  if (actual !== expected) throw new Fault('VERSION_CONFLICT', 'Документ изменился. Перечитайте текущую версию и объедините изменения; не повторяйте запись вслепую.', { currentVersion: actual }, 409);
}
