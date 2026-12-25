import crypto from 'crypto';
import prisma from '../db/prisma.js';
import { AccessService, lockTaskParents, retryTaskProjectChange } from './access.service.js';
import { ActivityService } from './activity.service.js';
import { getStorageProvider } from '../storage/index.js';
import { validateFileBuffer } from '../utils/file-validator.js';
import { LIMITS } from '../config/limits.js';
import { Actor } from '../types/auth.js';
import { AppError, NotFoundError, ValidationError, ForbiddenError } from '../errors/app-error.js';
import { hashToken } from '../share/crypto.js';
import { withTransaction } from '../db/tx.js';
import { ShareService } from './share.service.js';

export interface AttachmentDTO {
  id: string;
  workspaceId: string;
  taskId: string;
  commentId: string | null;
  followUpId: string | null;
  isInternal: boolean;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  hashSha256: string;
  uploadedById: string;
  isCommentAttachment: boolean;
  createdAt: string;
}

export function toAttachmentDTO(att: any): AttachmentDTO {
  return {
    id: att.id,
    workspaceId: att.workspaceId,
    taskId: att.taskId,
    commentId: att.commentId,
    followUpId: att.followUpId ?? null,
    isInternal: Boolean(att.isInternal || att.commentId || att.followUpId),
    filename: att.filename,
    mimeType: att.mimeType,
    sizeBytes: att.sizeBytes,
    hashSha256: att.hashSha256,
    uploadedById: att.uploadedById,
    isCommentAttachment: Boolean(att.commentId),
    createdAt: att.createdAt.toISOString(),
  };
}

export class AttachmentService {
  /**
   * Upload de anexo com validação rigorosa de assinatura, limites e cota (E3.7-b).
   */
  static async uploadAttachment(params: {
    taskId: string;
    commentId?: string;
    followUpId?: string;
    isInternal?: boolean;
    filename: string;
    buffer: Buffer;
    actor: Actor;
  }): Promise<AttachmentDTO> {
    const { taskId, commentId, followUpId, filename, buffer, actor } = params;
    if (commentId && followUpId) throw new ValidationError('Anexo não pode pertencer a nota e atividade ao mesmo tempo.');

    const task = await AccessService.getAuthorizedTask(taskId, actor, 'create_resource');

    // Validação de limite por arquivo (20 MiB)
    if (buffer.length > LIMITS.ATTACHMENT_MAX_SIZE_BYTES) {
      throw new ValidationError(`Arquivo excede o limite máximo permitido de 20 MiB (${LIMITS.ATTACHMENT_MAX_SIZE_BYTES} bytes).`);
    }

    // Validação de cota do workspace (10 GiB)
    const currentUsage = await this.getWorkspaceStorageUsage(task.workspaceId);
    if (currentUsage + buffer.length > LIMITS.ATTACHMENT_MAX_WORKSPACE_BYTES) {
      throw new ValidationError(
        'A cota máxima de armazenamento do workspace foi atingida.'
      );
    }

    // Se vinculado a comentário, valida se o comentário existe e pertence à tarefa
    if (commentId) {
      const comment = await prisma.comment.findUnique({
        where: { id: commentId },
        select: { id: true, taskId: true },
      });
      if (!comment || comment.taskId !== task.id) {
        throw new ValidationError('Comentário informado não pertence a esta tarefa.');
      }
    }
    if (followUpId) {
      const item = await prisma.taskFollowUp.findFirst({ where: { id: followUpId, taskId, deletedAt: null }, select: { id: true } });
      if (!item) throw new ValidationError('Atividade informada não pertence a esta tarefa.');
    }

    // Validação de bytes e extensão real
    const validated = validateFileBuffer(buffer, filename);

    // Chave de armazenamento opaca (isolamento e prevenção de path traversal)
    const storageKey = `${task.workspaceId}/${Date.now()}-${crypto.randomBytes(8).toString('hex')}${validated.extension}`;

    // Gravação física
    const storageResult = await getStorageProvider().save(storageKey, buffer);

    // Criação no banco de dados
    let attachment;
    try {
      attachment = await retryTaskProjectChange(() => withTransaction(async (tx) => {
        const lockedTask = await lockTaskParents(tx, task.id);
        if (commentId) {
          await tx.$queryRaw`SELECT "id" FROM "comments" WHERE "id" = ${commentId} FOR UPDATE`;
          const row = await tx.comment.findFirst({ where: { id: commentId, taskId }, select: { userId: true } });
          const member = await AccessService.getMembership(task.workspaceId, actor);
          if (!row) throw new NotFoundError('Comentário não encontrado.');
          if (row.userId !== actor.id && member?.role !== 'ADMIN') throw new ForbiddenError('Somente autoria ou ADMIN pode anexar ao comentário.');
          const count = await tx.attachment.count({ where: { commentId } });
          if (count >= 10) throw new AppError(422, 'ATTACHMENT_NOT_LINKABLE', 'Uma nota aceita no máximo 10 anexos.');
        }
        if (followUpId) {
          await tx.$queryRaw`SELECT "id" FROM "task_follow_ups" WHERE "id" = ${followUpId} FOR UPDATE`;
          const row = await tx.taskFollowUp.findFirst({ where: { id: followUpId, taskId, deletedAt: null }, select: { createdById: true, assigneeId: true } });
          const member = await AccessService.getMembership(task.workspaceId, actor);
          if (!row) throw new NotFoundError('Atividade não encontrada.');
          if (row.createdById !== actor.id && row.assigneeId !== actor.id && member?.role !== 'ADMIN') throw new ForbiddenError('Somente autoria, responsável ou ADMIN pode anexar à atividade.');
          const count = await tx.attachment.count({ where: { followUpId } });
          if (count >= 10) throw new AppError(422, 'ATTACHMENT_NOT_LINKABLE', 'Uma atividade aceita no máximo 10 anexos.');
        }
        const created = await tx.attachment.create({
          data: {
            workspaceId: task.workspaceId,
            taskId: task.id,
            commentId: commentId || null,
            followUpId: followUpId || null,
            isInternal: Boolean(params.isInternal || commentId || followUpId),
            storageKey,
            filename: validated.sanitizedFilename,
            mimeType: validated.mimeType,
            sizeBytes: storageResult.sizeBytes,
            hashSha256: storageResult.hashSha256,
            uploadedById: actor.id,
          },
        });
        await ActivityService.log({
          workspaceId: task.workspaceId, projectId: lockedTask.projectId, taskId: task.id, actor,
          action: 'attachment.uploaded',
          details: { attachmentId: created.id, ...(created.isInternal ? {} : { filename: created.filename }), sizeBytes: created.sizeBytes,
            mimeType: created.mimeType, isCommentAttachment: Boolean(commentId) },
        }, tx);
        await tx.task.update({ where: { id: task.id }, data: { version: { increment: 1 } } });
        return created;
      }));
    } catch (error) {
      await getStorageProvider().delete(storageKey).catch(() => {});
      throw error;
    }

    await ShareService.touchPublicContent(task.id);

    return toAttachmentDTO(attachment);
  }

  /**
   * Recupera anexo para download interno por membro autenticado (E3.7-c).
   */
  static async getAttachmentForInternalDownload(
    attachmentId: string,
    actor: Actor
  ) {
    const attachment = await prisma.attachment.findUnique({
      where: { id: attachmentId },
      include: {
        task: {
          select: { id: true, workspaceId: true, projectId: true },
        },
      },
    });

    if (!attachment) {
      throw new NotFoundError('Anexo não encontrado.');
    }

    // Verifica se o ator tem permissão de leitura na tarefa associada
    await AccessService.getAuthorizedTask(attachment.taskId, actor, 'read_task');
    if (attachment.isInternal && !attachment.commentId && !attachment.followUpId) {
      const membership = await AccessService.getMembership(attachment.workspaceId, actor);
      if (attachment.uploadedById !== actor.id && membership?.role !== 'ADMIN') throw new NotFoundError('Anexo não encontrado.');
    }
    if (attachment.followUpId) {
      const followUp = await prisma.taskFollowUp.findUnique({ where: { id: attachment.followUpId }, select: { deletedAt: true } });
      if (!followUp || followUp.deletedAt) throw new NotFoundError('Anexo não encontrado.');
    }

    const fileResult = await getStorageProvider().get(attachment.storageKey);
    if (!fileResult) {
      throw new NotFoundError('Arquivo físico não encontrado no armazenamento.');
    }

    return {
      attachment,
      fileResult,
    };
  }

  /**
   * Recupera anexo para download público via compartilhamento por PIN (E3.7-c / T10).
   * - Share deve ser válido e ativo.
   * - Anexo deve pertencer à tarefa do share.
   * - Anexo NÃO pode ser de comentário (comentários são sempre internos).
   * - Anexo deve estar na seleção explícita de TaskShareAttachment.
   */
  static async getAttachmentForPublicDownload(
    shareToken: string,
    attachmentId: string
  ) {
    const tokenHash = hashToken(shareToken);

    const share = await prisma.taskShare.findUnique({
      where: { tokenHash },
      include: {
        attachments: {
          where: { attachmentId },
        },
      },
    });

    if (!share) {
      throw new NotFoundError('Compartilhamento não encontrado.', 'SHARE_NOT_FOUND');
    }

    if (share.revokedAt) {
      throw new NotFoundError('Compartilhamento foi revogado.', 'SHARE_REVOKED');
    }

    if (new Date() > share.expiresAt) {
      throw new NotFoundError('Compartilhamento expirou.', 'SHARE_EXPIRED');
    }

    if (!share.showAttachments) {
      throw new ForbiddenError('A visualização de anexos está desabilitada neste compartilhamento.');
    }

    // Verifica seleção explícita
    if (share.attachments.length === 0) {
      throw new NotFoundError('Anexo não selecionado para compartilhamento público.');
    }

    const attachment = await prisma.attachment.findUnique({
      where: { id: attachmentId },
    });

    if (!attachment || attachment.taskId !== share.taskId) {
      throw new NotFoundError('Anexo não pertence à tarefa compartilhada.');
    }

    // Invariante de Segurança: anexos de comentários NUNCA são públicos
    if (attachment.isInternal || attachment.commentId || attachment.followUpId) {
      throw new ForbiddenError('Anexos de comentários são estritamente internos e confidenciais.');
    }

    const fileResult = await getStorageProvider().get(attachment.storageKey);
    if (!fileResult) {
      throw new NotFoundError('Arquivo físico não encontrado no armazenamento.');
    }

    return {
      attachment,
      fileResult,
    };
  }

  /**
   * Remove anexo com auditoria e exclusão física (E3.7-c).
   * Apenas o autor do anexo ou ADMIN pode remover.
   */
  static async deleteAttachment(attachmentId: string, actor: Actor) {
    const attachment = await prisma.attachment.findUnique({
      where: { id: attachmentId },
      include: {
        task: {
          select: { id: true, workspaceId: true, projectId: true },
        },
      },
    });

    if (!attachment) {
      throw new NotFoundError('Anexo não encontrado.');
    }

    await AccessService.getAuthorizedTask(attachment.taskId, actor, 'delete_resource');
    const membership = await AccessService.getMembership(attachment.workspaceId, actor);
    if (!membership) throw new NotFoundError('Anexo não encontrado.');
    if (membership.role !== 'ADMIN' && attachment.uploadedById !== actor.id) {
      throw new ForbiddenError('Apenas o autor do anexo ou um ADMIN pode removê-lo.', 'NOT_RESOURCE_AUTHOR');
    }

    const stored = await getStorageProvider().get(attachment.storageKey);
    if (!stored) throw new NotFoundError('Arquivo físico não encontrado no armazenamento.');
    const chunks: Buffer[] = [];
    for await (const chunk of stored.stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const content = Buffer.concat(chunks);
    await getStorageProvider().delete(attachment.storageKey);
    try {
      await withTransaction(async (tx) => {
        await tx.attachment.delete({ where: { id: attachmentId } });
        await ActivityService.log({
          workspaceId: attachment.workspaceId, projectId: attachment.task.projectId,
          taskId: attachment.taskId, actor, action: 'attachment.deleted',
          details: { attachmentId, ...(attachment.isInternal ? {} : { filename: attachment.filename }) },
        }, tx);
        await tx.task.update({ where: { id: attachment.taskId }, data: { version: { increment: 1 } } });
      });
    } catch (error) {
      await getStorageProvider().save(attachment.storageKey, content).catch(() => {});
      throw error;
    }
    await ShareService.touchPublicContent(attachment.taskId);

    return { success: true };
  }

  /**
   * Lista anexos de uma tarefa para membros autenticados.
   */
  static async listTaskAttachments(
    taskId: string,
    actor: Actor
  ): Promise<AttachmentDTO[]> {
    const task = await AccessService.getAuthorizedTask(taskId, actor, 'read_task');
    const membership = await AccessService.getMembership(task.workspaceId, actor);

    const attachments = await prisma.attachment.findMany({
      where: {
        taskId: task.id,
        AND: [{ OR: [
          { isInternal: false },
          { commentId: { not: null } },
          { followUpId: { not: null } },
          ...(membership?.role === 'ADMIN' ? [{ isInternal: true, commentId: null, followUpId: null }] : []),
          { uploadedById: actor.id },
        ] }, { OR: [{ followUpId: null }, { followUp: { is: { deletedAt: null } } }] }],
      },
      orderBy: { createdAt: 'desc' },
    });

    return attachments.map(toAttachmentDTO);
  }

  /**
   * Calcula o espaço em bytes ocupado por anexos em um workspace.
   */
  static async getWorkspaceStorageUsage(workspaceId: string): Promise<number> {
    const sum = await prisma.attachment.aggregate({
      where: { workspaceId },
      _sum: { sizeBytes: true },
    });

    return sum._sum.sizeBytes || 0;
  }
}
