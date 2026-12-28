import { Prisma } from '@prisma/client';
import prisma from '../db/prisma.js';
import { withTransaction } from '../db/tx.js';
import { Actor } from '../types/auth.js';
import { AccessService, lockTaskParents, retryTaskProjectChange } from './access.service.js';
import { ActivityService } from './activity.service.js';
import { AppError, ConflictError, ForbiddenError, NotFoundError, VersionConflictError } from '../errors/app-error.js';
import { buildCursorResponse, parsePaginationParams } from '../utils/pagination.js';
import { countVisibleText, sanitizeRichText } from '../utils/rich-text.js';
import { toAttachmentDTO } from './attachment.service.js';

const include = { attachments: true } satisfies Prisma.TaskFollowUpInclude;
type Item = Prisma.TaskFollowUpGetPayload<{ include: typeof include }>;
const missing = () => new NotFoundError('Atividade não encontrada.');
const dto = (item: Item) => ({ ...item, dueAt: item.dueAt.toISOString(), completedAt: item.completedAt?.toISOString() ?? null, deletedAt: item.deletedAt?.toISOString() ?? null, createdAt: item.createdAt.toISOString(), updatedAt: item.updatedAt.toISOString(), attachments: item.attachments.map(toAttachmentDTO) });
const bodyValue = (value?: string | null) => {
  if (value == null) return null;
  const clean = sanitizeRichText(value);
  if (clean.length > 50000 || countVisibleText(clean) > 10000) throw new AppError(400, 'VALIDATION_ERROR', 'Descrição excede o limite permitido.');
  return clean;
};
const dueDate = (value: string) => {
  if (!/(Z|[+-]\d{2}:\d{2})$/i.test(value)) throw new AppError(400, 'VALIDATION_ERROR', 'Prazo precisa incluir fuso horário.');
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new AppError(400, 'VALIDATION_ERROR', 'Prazo inválido.');
  return date;
};

export class FollowUpService {
  static async assertTaskAccess(taskId: string, actor: Actor, write = false) {
    const { task } = await this.task(taskId, actor, write);
    return task;
  }
  private static async lockOpenTask(tx: Prisma.TransactionClient, taskId: string) {
    try {
      await lockTaskParents(tx, taskId);
    } catch (error) {
      if (error instanceof NotFoundError) throw new ConflictError('Tarefa ou projeto encerrado.', 'TASK_CLOSED');
      throw error;
    }
    const task = await tx.task.findUnique({ where: { id: taskId }, include: { column: { select: { id: true, name: true, isDoneColumn: true } }, project: { select: { id: true, workspaceId: true, isArchived: true, deletedAt: true, workspace: { select: { isArchived: true, deletedAt: true } } } } } });
    if (!task || task.deletedAt || task.isArchived || task.project.isArchived || task.project.deletedAt || task.project.workspace.isArchived || task.project.workspace.deletedAt) throw new ConflictError('Tarefa ou projeto encerrado.', 'TASK_CLOSED');
    return task;
  }
  private static async task(taskId: string, actor: Actor, write = false) {
    const candidate = await prisma.task.findUnique({ where: { id: taskId }, include: { project: { select: { id: true, workspaceId: true, isArchived: true, deletedAt: true, workspace: { select: { isArchived: true, deletedAt: true } } } } } });
    if (!candidate) throw new NotFoundError('Tarefa não encontrada.');
    // A autorização precede o estado apenas nestas rotas novas; externo/inativo continua mascarado.
    await AccessService.assertCan(actor, 'read_task', { workspaceId: candidate.workspaceId, projectId: candidate.projectId });
    if (write) await AccessService.assertCan(actor, 'create_follow_up', { workspaceId: candidate.workspaceId, projectId: candidate.projectId });
    const closed = Boolean(candidate.deletedAt || candidate.isArchived || candidate.project.isArchived || candidate.project.deletedAt || candidate.project.workspace.isArchived || candidate.project.workspace.deletedAt);
    if (closed) {
      if (write) throw new ConflictError('Tarefa ou projeto encerrado.', 'TASK_CLOSED');
      throw new NotFoundError('Tarefa não encontrada.');
    }
    const task = await AccessService.getAuthorizedTask(taskId, actor, 'read_task');
    if (write) {
      const project = await prisma.project.findUnique({ where: { id: task.projectId }, select: { isArchived: true, deletedAt: true, workspace: { select: { isArchived: true, deletedAt: true } } } });
      if (task.isArchived || task.deletedAt || project?.isArchived || project?.deletedAt || project?.workspace.isArchived || project?.workspace.deletedAt) throw new ConflictError('Tarefa ou projeto encerrado.', 'TASK_CLOSED');
    }
    const column = await prisma.column.findUnique({ where: { id: task.columnId }, select: { id: true, name: true, isDoneColumn: true } });
    if (!column) throw new NotFoundError('Tarefa não encontrada.');
    return { task, column };
  }

  private static async item(taskId: string, id: string, actor: Actor) {
    const { task } = await this.task(taskId, actor);
    const item = await prisma.taskFollowUp.findFirst({ where: { id, taskId: task.id, deletedAt: null }, include });
    if (!item) throw missing();
    return { task, item };
  }

  private static async assertItemWritable(workspaceId: string, item: Pick<Item, 'createdById' | 'assigneeId'>, actor: Actor) {
    const membership = await AccessService.getMembership(workspaceId, actor);
    if (membership?.role !== 'ADMIN' && item.createdById !== actor.id && item.assigneeId !== actor.id) throw new ForbiddenError('Somente autoria, responsável ou ADMIN pode alterar a atividade.');
  }

  static async list(taskId: string, actor: Actor, query: { status?: 'pending'|'done'|'all'; cursor?: string; limit?: string|number } = {}) {
    const { task } = await this.task(taskId, actor);
    const { cursor, limit } = parsePaginationParams(query);
    const status = query.status ?? 'all';
    if (!['pending', 'done', 'all'].includes(status)) throw new AppError(400, 'VALIDATION_ERROR', 'Status inválido.');
    const where: Prisma.TaskFollowUpWhereInput = { taskId: task.id, deletedAt: null, ...(status === 'pending' ? { completedAt: null } : status === 'done' ? { completedAt: { not: null } } : {}) };
    if (cursor && !await prisma.taskFollowUp.findFirst({ where: { id: cursor, taskId: task.id, deletedAt: null }, select: { id: true } })) throw new AppError(400, 'INVALID_CURSOR', 'Cursor inválido.');
    const orderBy: Prisma.TaskFollowUpOrderByWithRelationInput[] = status === 'pending' ? [{ dueAt: 'asc' }, { id: 'asc' }] : status === 'done' ? [{ completedAt: 'desc' }, { id: 'desc' }] : [{ createdAt: 'desc' }, { id: 'desc' }];
    const rows = await prisma.taskFollowUp.findMany({ where, orderBy, take: limit + 1, cursor: cursor ? { id: cursor } : undefined, skip: cursor ? 1 : 0, include });
    const page = buildCursorResponse(rows, limit);
    return { ...page, data: page.data.map(dto) };
  }

  static async get(taskId: string, id: string, actor: Actor) { const { item } = await this.item(taskId, id, actor);
  return dto(item); }

  static async create(taskId: string, input: { title: string; body?: string; dueAt: string; assigneeId?: string; attachmentIds?: string[]; completed?: boolean }, actor: Actor, transactionClient?: Prisma.TransactionClient) {
    const { task, column } = await this.task(taskId, actor, true);
    const title = input.title.trim();
    if (!title || title.length > 200) throw new AppError(400, 'VALIDATION_ERROR', 'Título deve ter de 1 a 200 caracteres.');
    if (column.isDoneColumn && !input.completed) throw new ConflictError('Tarefa concluída não aceita nova atividade pendente.', 'TASK_COMPLETED');
    const when = dueDate(input.dueAt);
    const createInTransaction = async (tx: Prisma.TransactionClient) => {
      const fresh = await this.lockOpenTask(tx, task.id);
      if (fresh.column.isDoneColumn && !input.completed) throw new ConflictError('Tarefa concluída não aceita nova atividade pendente.', 'TASK_COMPLETED');
      const member = await tx.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: task.workspaceId, userId: input.assigneeId ?? actor.id } }, select: { userId: true, name: true, status: true } });
      if (!member || member.status !== 'ACTIVE') throw new AppError(422, 'ASSIGNEE_NOT_MEMBER', 'Responsável precisa ser membro ativo.');
      const actorName = 'name' in actor ? actor.name : 'Usuário';
      const item = await tx.taskFollowUp.create({ data: { workspaceId: task.workspaceId, taskId: task.id, originColumnId: fresh.column.id, originColumnName: fresh.column.name, title, body: bodyValue(input.body), dueAt: when, assigneeId: member.userId, assigneeName: member.name, createdById: actor.id, createdByName: actorName, ...(input.completed ? { completedAt: new Date(), completedById: actor.id, completedByName: actorName } : {}) }, include });
      if (input.attachmentIds?.length) await this.linkAttachments(tx, task.id, task.workspaceId, item.id, input.attachmentIds, actor.id);
      await ActivityService.log({ workspaceId: task.workspaceId, projectId: fresh.projectId, taskId: task.id, actor, action: 'follow_up_created', details: { followUpId: item.id, dueAt: item.dueAt.toISOString(), assigneeId: item.assigneeId } }, tx);
      await tx.task.update({ where: { id: task.id }, data: { version: { increment: 1 } } });
      const final = await tx.taskFollowUp.findUniqueOrThrow({ where: { id: item.id }, include });
      return dto(final);
    };
    return transactionClient ? createInTransaction(transactionClient) : retryTaskProjectChange(() => withTransaction(createInTransaction));
  }

  private static async linkAttachments(tx: Prisma.TransactionClient, taskId: string, workspaceId: string, followUpId: string, ids: string[], uploaderId: string) {
    if (new Set(ids).size !== ids.length || ids.length > 10) throw new AppError(422, 'ATTACHMENT_NOT_LINKABLE', 'Lista de anexos inválida.');
    for (const id of [...ids].sort()) await tx.$queryRaw`SELECT "id" FROM "attachments" WHERE "id" = ${id} FOR UPDATE`;
    const rows = await tx.attachment.findMany({ where: { id: { in: ids }, taskId, workspaceId, uploadedById: uploaderId, isInternal: true, OR: [{ commentId: null, followUpId: null }, { followUpId }] }, select: { id: true } });
    if (rows.length !== ids.length) throw new AppError(422, 'ATTACHMENT_NOT_LINKABLE', 'Anexo não pode ser associado.');
    await tx.attachment.updateMany({ where: { id: { in: ids } }, data: { followUpId, isInternal: true } });
  }

  static async update(taskId: string, id: string, input: { version: number; title?: string; body?: string | null; dueAt?: string; assigneeId?: string; attachmentIds?: string[] }, actor: Actor) {
    if (Object.keys(input).every(key => key === 'version')) throw new AppError(400, 'VALIDATION_ERROR', 'Informe ao menos um campo para atualizar.');
    const { task } = await this.item(taskId, id, actor);
    const update: Prisma.TaskFollowUpUpdateInput = { version: { increment: 1 } };
    if (input.title !== undefined) {
      const t = input.title.trim();
      if (!t || t.length > 200) throw new AppError(400, 'VALIDATION_ERROR', 'Título inválido.');
      update.title = t;
    }
    if (input.body !== undefined) update.body = bodyValue(input.body);
    if (input.dueAt !== undefined) update.dueAt = dueDate(input.dueAt);
    if (input.assigneeId !== undefined) {
      const m = await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: task.workspaceId, userId: input.assigneeId } }, select: { userId: true, name: true, status: true } });
      if (!m || m.status !== 'ACTIVE') throw new AppError(422, 'ASSIGNEE_NOT_MEMBER', 'Responsável precisa ser membro ativo.');
      update.assigneeId = m.userId;
      update.assigneeName = m.name;
    }
    return retryTaskProjectChange(() => withTransaction(async tx => {
      const freshTask = await this.lockOpenTask(tx, taskId);
      await AccessService.assertCan(actor, 'create_follow_up', { workspaceId: freshTask.workspaceId, projectId: freshTask.projectId });
      await tx.$queryRaw`SELECT "id" FROM "task_follow_ups" WHERE "id" = ${id} FOR UPDATE`;
      const current = await tx.taskFollowUp.findFirst({ where: { id, taskId, deletedAt: null }, select: { version: true, createdById: true, assigneeId: true } });
      if (!current) throw missing();
      await this.assertItemWritable(task.workspaceId, current, actor);
      if (current.version !== input.version) throw new VersionConflictError('Atividade modificada.', current.version);
      await tx.taskFollowUp.update({ where: { id }, data: update });
      if (input.attachmentIds !== undefined) {
        await tx.attachment.updateMany({ where: { followUpId: id, id: { notIn: input.attachmentIds } }, data: { followUpId: null } });
        await this.linkAttachments(tx, taskId, task.workspaceId, id, input.attachmentIds, actor.id);
      }
      await ActivityService.log({ workspaceId: task.workspaceId, projectId: freshTask.projectId, taskId, actor, action: 'follow_up_updated', details: { followUpId: id, fields: Object.keys(input).filter(k => k !== 'version') } }, tx);
      await tx.task.update({ where: { id: taskId }, data: { version: { increment: 1 } } });
      return dto(await tx.taskFollowUp.findUniqueOrThrow({ where: { id }, include }));
    }));
  }

  static async transition(taskId: string, id: string, version: number, kind: 'complete'|'reopen', actor: Actor) {
    const { task } = await this.item(taskId, id, actor);
    return retryTaskProjectChange(() => withTransaction(async tx => {
      const freshTask = await this.lockOpenTask(tx, taskId);
      await AccessService.assertCan(actor, 'create_follow_up', { workspaceId: freshTask.workspaceId, projectId: freshTask.projectId });
      await tx.$queryRaw`SELECT "id" FROM "task_follow_ups" WHERE "id" = ${id} FOR UPDATE`;
      const fresh = await tx.taskFollowUp.findFirst({ where: { id, taskId, deletedAt: null } });
      if (!fresh) throw missing();
      await this.assertItemWritable(task.workspaceId, fresh, actor);
      if (fresh.version !== version) throw new VersionConflictError('Atividade modificada.', fresh.version);
      if (kind === 'complete' && fresh.completedAt) throw new ConflictError('Atividade já concluída.', 'FOLLOW_UP_ALREADY_COMPLETED');
      if (kind === 'reopen' && !fresh.completedAt) throw new ConflictError('Atividade não está concluída.', 'FOLLOW_UP_NOT_COMPLETED');
      if (kind === 'reopen' && freshTask.column.isDoneColumn) throw new ConflictError('Tarefa concluída não aceita atividade pendente.', 'TASK_COMPLETED');
      const actorName = 'name' in actor ? actor.name : 'Usuário';
      const result = await tx.taskFollowUp.update({ where: { id }, data: { version: { increment: 1 }, ...(kind === 'complete' ? { completedAt: new Date(), completedById: actor.id, completedByName: actorName } : { completedAt: null, completedById: null, completedByName: null }) }, include });
      await ActivityService.log({ workspaceId: task.workspaceId, projectId: freshTask.projectId, taskId, actor, action: kind === 'complete' ? 'follow_up_completed' : 'follow_up_reopened', details: { followUpId: id } }, tx);
      await tx.task.update({ where: { id: taskId }, data: { version: { increment: 1 } } });
      return dto(result);
    }));
  }

  static async delete(taskId: string, id: string, version: number, actor: Actor) {
    const { task } = await this.item(taskId, id, actor);
    await retryTaskProjectChange(() => withTransaction(async tx => {
      const freshTask = await this.lockOpenTask(tx, taskId);
      await AccessService.assertCan(actor, 'create_follow_up', { workspaceId: freshTask.workspaceId, projectId: freshTask.projectId });
      await tx.$queryRaw`SELECT "id" FROM "task_follow_ups" WHERE "id" = ${id} FOR UPDATE`;
      const fresh = await tx.taskFollowUp.findFirst({ where: { id, taskId, deletedAt: null }, select: { version: true, createdById: true, assigneeId: true } });
      if (!fresh) throw missing();
      await this.assertItemWritable(task.workspaceId, fresh, actor);
      if (fresh.version !== version) throw new VersionConflictError('Atividade modificada.', fresh.version);
      await tx.taskFollowUp.update({ where: { id }, data: { deletedAt: new Date(), version: { increment: 1 } } });
      await ActivityService.log({ workspaceId: task.workspaceId, projectId: freshTask.projectId, taskId, actor, action: 'follow_up_deleted', details: { followUpId: id } }, tx);
      await tx.task.update({ where: { id: taskId }, data: { version: { increment: 1 } } });
    }));
  }

  static async nextByTask(taskIds: string[]) {
    if (!taskIds.length) return new Map<string, any>();
    const rows = await prisma.taskFollowUp.findMany({ where: { taskId: { in: taskIds }, deletedAt: null, completedAt: null, workspace: { isArchived: false, deletedAt: null }, task: { deletedAt: null, isArchived: false, project: { isArchived: false, deletedAt: null }, column: { isDoneColumn: false } } }, orderBy: [{ dueAt: 'asc' }, { id: 'asc' }], distinct: ['taskId'], select: { id: true, taskId: true, title: true, dueAt: true, assigneeName: true } });
    return new Map(rows.map(row => [row.taskId, { id: row.id, title: row.title, dueAt: row.dueAt.toISOString(), assigneeName: row.assigneeName }]));
  }

  static async listMine(actor: Actor, query: { from?: string; to?: string; q?: string; cursor?: string; limit?: string|number }) {
    if (!actor || actor.type !== 'user') throw new NotFoundError('Atividades não encontradas.');
    if (!!query.from !== !!query.to) throw new AppError(400, 'VALIDATION_ERROR', 'from e to devem ser informados juntos.');
    const { cursor, limit } = parsePaginationParams(query);
    const memberships = await prisma.workspaceMember.findMany({ where: { userId: actor.id, status: 'ACTIVE', workspace: { isArchived: false, deletedAt: null } }, select: { workspaceId: true } });
    const workspaceIds = memberships.map(m => m.workspaceId);
    if (!workspaceIds.length) {
      if (cursor) throw new AppError(400, 'INVALID_CURSOR', 'Cursor inválido.');
      return { data: [], pagination: { cursor: null, hasMore: false, limit } };
    }
    const where: Prisma.TaskFollowUpWhereInput = { workspaceId: { in: workspaceIds }, assigneeId: actor.id, deletedAt: null, completedAt: null, task: { deletedAt: null, isArchived: false, column: { isDoneColumn: false }, project: { isArchived: false, deletedAt: null } } };
    if (query.from && query.to) {
      const from = new Date(query.from);
      const to = new Date(query.to);
      if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || from > to) throw new AppError(400, 'VALIDATION_ERROR', 'Intervalo inválido.');
      where.dueAt = { gte: from, lte: to };
    }
    if (query.q?.trim()) {
      const q = query.q.trim();
      const code = q.match(/^([\w]+)-(\d+)$/);
      where.OR = [{ title: { contains: q, mode: 'insensitive' } }, { task: { title: { contains: q, mode: 'insensitive' } } }, { task: { project: { name: { contains: q, mode: 'insensitive' } } } }, ...(code ? [{ task: { taskNumber: Number(code[2]), project: { key: { equals: code[1], mode: 'insensitive' } } } } as Prisma.TaskFollowUpWhereInput] : /^\d+$/.test(q) ? [{ task: { taskNumber: Number(q) } } as Prisma.TaskFollowUpWhereInput] : [])];
    }
    if (cursor && !await prisma.taskFollowUp.findFirst({ where: { id: cursor, workspaceId: { in: workspaceIds } }, select: { id: true } })) throw new AppError(400, 'INVALID_CURSOR', 'Cursor inválido.');
    const rows = await prisma.taskFollowUp.findMany({ where, orderBy: [{ dueAt: 'asc' }, { id: 'asc' }], take: limit + 1, cursor: cursor ? { id: cursor } : undefined, skip: cursor ? 1 : 0, include: { ...include, task: { include: { project: true, column: true } } } });
    const page = buildCursorResponse(rows, limit);
    return { ...page, data: page.data.map((item: any) => ({ ...dto(item), task: { id: item.task.id, taskNumber: item.task.taskNumber, displayCode: `${item.task.project.key || 'PROJ'}-${item.task.taskNumber}`, title: item.task.title, projectId: item.task.projectId, projectName: item.task.project.name, columnId: item.task.columnId, columnName: item.task.column.name, isDoneColumn: item.task.column.isDoneColumn } })) };
  }
}
