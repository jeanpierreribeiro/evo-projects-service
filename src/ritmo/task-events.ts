import prisma from '../db/prisma.js';
import { RitmoClient, RitmoLogger, RitmoSendResult, defaultRitmoLogger } from './client.js';
import { ritmoSettings } from './config.js';
import { TaskEventSource, buildTaskTrackEvent, eventForColumnChange } from './events.js';

/**
 * Disparo dos eventos de tarefa para o Rítmo (D8b).
 *
 * Tudo aqui roda **depois** da transação de banco e **sem bloquear** a resposta
 * da rota (`fireTaskEvent` / `fireTaskColumnChange` são dispara-e-esquece).
 * Tarefa sem `TaskCrmLink` não gera evento: os eventos só interessam quando há
 * contato do CRM vinculado (`userId = "crm:<contato>"`).
 */
export interface PublishTaskEventOptions {
  client?: RitmoClient;
  logger?: RitmoLogger;
}

export type TaskPublishResult = RitmoSendResult;

let sharedClient: RitmoClient | null = null;

/** Cliente único do processo, montado a partir do ambiente já validado. */
export function getRitmoClient(): RitmoClient {
  if (!sharedClient) {
    sharedClient = new RitmoClient({ settings: ritmoSettings() });
  }
  return sharedClient;
}

type LoadedTask = NonNullable<Awaited<ReturnType<typeof loadTask>>>;

async function loadTask(taskId: string) {
  return prisma.task.findUnique({
    where: { id: taskId },
    include: {
      column: { select: { id: true, name: true, isDoneColumn: true } },
      crmLink: true,
    },
  });
}

function toEventSource(task: LoadedTask): TaskEventSource {
  return {
    id: task.id,
    taskNumber: task.taskNumber,
    projectId: task.projectId,
    workspaceId: task.workspaceId,
    title: task.title,
    priority: task.priority,
    version: task.version,
    assigneeId: task.assigneeId,
    dueDate: task.dueDate,
    updatedAt: task.updatedAt,
    completedAt: task.completedAt,
    column: {
      id: task.column.id,
      name: task.column.name,
      isDoneColumn: task.column.isDoneColumn,
    },
  };
}

function logFailure(logger: RitmoLogger, event: string, error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error);
  logger.error(`falha ao publicar ${event} de tarefa: ${detail}`);
}

/** Envia o `track` da tarefa vinculada; devolve `skipped` quando não há o que enviar. */
async function dispatch(
  event: 'TASK_CREATED' | 'TASK_LINKED' | 'TASK_COMPLETED' | 'TASK_REOPENED',
  task: LoadedTask,
  client: RitmoClient
): Promise<TaskPublishResult> {
  const link = task.crmLink;
  if (!link?.crmContactId) return 'skipped';

  const payload = buildTaskTrackEvent(event, toEventSource(task), {
    crmContactId: link.crmContactId,
    crmConversationId: link.crmConversationId,
  });

  return client.track(payload);
}

/**
 * Publica um evento explícito da tarefa: `TASK_CREATED` (criada já com vínculo)
 * ou `TASK_LINKED` (vínculo com contato criado depois).
 */
export async function publishTaskEvent(
  event: 'TASK_CREATED' | 'TASK_LINKED',
  taskId: string,
  options: PublishTaskEventOptions = {}
): Promise<TaskPublishResult> {
  const client = options.client ?? getRitmoClient();
  if (!client.isEnabled()) return 'skipped';

  const task = await loadTask(taskId);
  if (!task) return 'skipped';

  return dispatch(event, task, client);
}

/**
 * Publica a conclusão ou a reabertura a partir de uma troca de coluna.
 * A coluna de origem é informada pelo chamador (o serviço já a conhece), então
 * a transição é resolvida aqui: entrar numa coluna `isDoneColumn` é
 * `TASK_COMPLETED`; sair dela é `TASK_REOPENED`; entre colunas comuns, nada.
 */
export async function publishTaskColumnChange(
  taskId: string,
  previousColumnId: string,
  options: PublishTaskEventOptions = {}
): Promise<TaskPublishResult> {
  const client = options.client ?? getRitmoClient();
  if (!client.isEnabled()) return 'skipped';

  const task = await loadTask(taskId);
  if (!task) return 'skipped';
  if (!task.crmLink?.crmContactId) return 'skipped';
  if (task.columnId === previousColumnId) return 'skipped';

  const previousColumn = await prisma.column.findUnique({
    where: { id: previousColumnId },
    select: { isDoneColumn: true },
  });
  if (!previousColumn) return 'skipped';

  const event = eventForColumnChange(Boolean(previousColumn.isDoneColumn), task.column.isDoneColumn);
  if (!event) return 'skipped';

  return dispatch(event, task, client);
}

/** Dispara e esquece: nunca atrasa a resposta da rota nem propaga erro. */
export function fireTaskEvent(
  event: 'TASK_CREATED' | 'TASK_LINKED',
  taskId: string,
  options: PublishTaskEventOptions = {}
): void {
  const logger = options.logger ?? defaultRitmoLogger;
  void publishTaskEvent(event, taskId, options).catch((error) => logFailure(logger, event, error));
}

/** Dispara e esquece a conclusão/reabertura por troca de coluna. */
export function fireTaskColumnChange(
  taskId: string,
  previousColumnId: string,
  options: PublishTaskEventOptions = {}
): void {
  const logger = options.logger ?? defaultRitmoLogger;
  void publishTaskColumnChange(taskId, previousColumnId, options).catch((error) =>
    logFailure(logger, 'TASK_COLUMN_CHANGE', error)
  );
}
