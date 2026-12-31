import { z } from 'zod';

// Только нужные для интерфейса поля Fleet. Zod отбрасывает служебные поля и ключи
// на каждом уровне, даже если в новой версии панели они появятся в dashboard.
const id = z.string().regex(/^[a-f0-9]{16}$/);
const scenarioId = z.string().min(1).max(200);
const text = z.string();
const names = z.array(text);
const node = z.object({
  id, name: text, agent: text, model: text.nullish(), platform: text.optional(),
  tools: names, availableTools: names.optional(), online: z.boolean(), paired: z.boolean(),
  paused: z.boolean(), waitingFor: id.nullish(), blocker: text.nullish(),
});
const summary = z.object({
  runId: text.optional(), stage: text.optional(), branch: text.optional(), commit: text.optional(),
  baseSha: text.nullish(), patchDigest: text.optional(), files: names.optional(),
  checks: z.array(z.object({ name: text, phase: text, status: text })).optional(),
});
const job = z.object({
  id, scenarioId, ticket: z.object({ key: text, title: text }), sourceRepository: text.nullish(),
  status: z.enum(['unassigned', 'queued', 'running', 'verified', 'failed', 'blocked', 'needs_clarification', 'cancelled']),
  nodeId: id.nullable(), createdAt: text, startedAt: text.nullish(), finishedAt: text.nullish(),
  tools: names, demo: z.boolean(), liveSample: z.boolean().optional(), webhook: z.boolean().optional(),
  draft: z.boolean(), reason: text.nullish(), model: text.nullish(), result: summary.nullish(),
  routing: z.object({ method: text }).optional(),
  usage: z.object({ usd: z.number().nullable(), inputTokens: z.number(), outputTokens: z.number(), source: text }).optional(),
  progress: z.array(z.object({ stage: text, title: text, at: text, attempt: z.number().nullish() })).optional(),
  interruptions: z.array(z.object({ nodeId: id, endedAt: text, reason: text })).optional(),
});
export type JiraJob = z.infer<typeof job>;
export const jiraDashboard = z.object({
  sourceRepository: text.nullable(), jiraConfigured: z.boolean(), jevConfigured: z.boolean(),
  openJobs: z.number(), nodes: z.array(node), jobs: z.array(job),
  scenarios: z.array(z.object({ id: scenarioId, title: text, tools: names, baseSha: text.nullish() })),
  toolNames: z.record(text, text), agentNames: z.record(text, text),
});

const submit = { action: z.literal('submit'), scenarioId, expectedSourceRepository: text.min(1).max(160).nullable() };
const action = z.union([
  z.strictObject({ action: z.literal('open'), jobId: id.optional() }),
  z.strictObject({ ...submit, issueKey: text.trim().regex(/^[a-z][a-z0-9_]*-\d+$/i).max(64).optional() }),
  z.strictObject({ ...submit, liveSample: z.literal(true), nodeId: id }),
  z.strictObject({ action: z.literal('route'), jobId: id, nodeId: id.optional() }),
  z.strictObject({ action: z.literal('cancel'), jobId: id }),
  z.strictObject({ action: z.literal('pause'), nodeId: id }),
  z.strictObject({ action: z.literal('artifact'), jobId: id, kind: z.enum(['draft', 'patch', 'swebench']) }),
  z.strictObject({ action: z.literal('import'), jobId: id, aboutId: z.uuid().optional() }),
]);
export type JiraAction = z.infer<typeof action>;
export const jiraEndpoints = {
  'GET /projects/{projectId}/jira': {
    summary: 'Ноды, очередь и результаты подключённой панели Jira AI Engineer (владелец)',
    query: z.strictObject({ job: id.optional() }),
    response: z.union([z.object({ configured: z.literal(false) }),
      jiraDashboard.extend({ configured: z.literal(true), panelUrl: z.url().nullable(), oneTime: z.boolean() })]),
  },
  'POST /projects/{projectId}/jira': {
    summary: 'Запустить сценарий, управлять очередью, получить артефакт или сохранить задачу Jira AI Engineer (владелец)',
    body: action,
    response: z.union([z.object({ url: z.url() }), z.object({ id }), z.object({ paused: z.boolean() }),
      z.object({ content: text }), z.object({ objectId: z.uuid(), version: z.number().int() })]),
  },
};
