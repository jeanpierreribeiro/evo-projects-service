import { uuidV5 } from './message-id.js';

/**
 * Eventos de tarefa do Projetos para o Rítmo (decisão D8, tarefa D8b).
 *
 * Só tarefas com contato do CRM vinculado (`TaskCrmLink.crmContactId`) geram
 * evento: tarefa interna não interessa à automação de mensagens. As propriedades
 * são enxutas — sem descrição, comentários nem campos personalizados.
 */
export type TaskRitmoEvent = 'TASK_CREATED' | 'TASK_LINKED' | 'TASK_COMPLETED' | 'TASK_REOPENED';

export interface TaskEventColumn {
  id: string;
  name: string;
  isDoneColumn: boolean;
}

/** Recorte da tarefa necessário para montar o evento. */
export interface TaskEventSource {
  id: string;
  taskNumber: number;
  projectId: string;
  workspaceId: string;
  title: string;
  priority: string;
  version: number;
  assigneeId?: string | null;
  dueDate?: Date | string | null;
  updatedAt?: Date | string | null;
  completedAt?: Date | string | null;
  column: TaskEventColumn;
}

export interface TaskCrmLinkData {
  crmContactId: string;
  crmConversationId?: string | null;
}

export interface TrackEventPayload {
  userId: string;
  event: TaskRitmoEvent;
  messageId: string;
  timestamp: string;
  properties: Record<string, unknown>;
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Carimbo do `messageId`. Conclusão e reabertura usam o `version` da tarefa
 * (muda a cada movimento); o vínculo usa o contato, porque vincular não altera
 * a versão da tarefa.
 */
export function taskMessageIdSeed(event: TaskRitmoEvent, task: TaskEventSource, link: TaskCrmLinkData): string {
  const stamp = event === 'TASK_LINKED' ? link.crmContactId : String(task.version);
  return `projects:task:${task.id}:${event}:${stamp}`;
}

export function buildTaskMessageId(event: TaskRitmoEvent, task: TaskEventSource, link: TaskCrmLinkData): string {
  return uuidV5(taskMessageIdSeed(event, task, link));
}

export function buildTaskEventProperties(
  event: TaskRitmoEvent,
  task: TaskEventSource,
  link: TaskCrmLinkData
): Record<string, unknown> {
  const properties: Record<string, unknown> = {
    taskId: task.id,
    taskNumber: task.taskNumber,
    projectId: task.projectId,
    workspaceId: task.workspaceId,
    title: task.title,
    columnId: task.column.id,
    columnName: task.column.name,
    priority: task.priority,
  };

  if (task.assigneeId) properties.assigneeId = task.assigneeId;

  const dueDate = toIso(task.dueDate);
  if (dueDate) properties.dueDate = dueDate;

  const conversationId = link.crmConversationId?.trim();
  if (conversationId) properties.crmConversationId = conversationId;

  if (event === 'TASK_COMPLETED') {
    properties.completedAt = toIso(task.completedAt) || toIso(task.updatedAt) || new Date().toISOString();
  }

  return properties;
}

/**
 * Corpo do `track` no Rítmo (Dittofeed): `userId = "crm:<contato>"`, evento,
 * `messageId` determinístico, `timestamp` ISO e propriedades enxutas.
 */
export function buildTaskTrackEvent(
  event: TaskRitmoEvent,
  task: TaskEventSource,
  link: TaskCrmLinkData
): TrackEventPayload {
  return {
    userId: `crm:${link.crmContactId}`,
    event,
    messageId: buildTaskMessageId(event, task, link),
    timestamp: toIso(task.updatedAt) || new Date().toISOString(),
    properties: buildTaskEventProperties(event, task, link),
  };
}

/**
 * Evento correspondente a uma troca de coluna: entrar numa coluna de conclusão
 * é `TASK_COMPLETED`; sair dela é `TASK_REOPENED`; entre colunas comuns, nada.
 */
export function eventForColumnChange(wasDoneColumn: boolean, isDoneColumn: boolean): TaskRitmoEvent | null {
  if (!wasDoneColumn && isDoneColumn) return 'TASK_COMPLETED';
  if (wasDoneColumn && !isDoneColumn) return 'TASK_REOPENED';
  return null;
}
