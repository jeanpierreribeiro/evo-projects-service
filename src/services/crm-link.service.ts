import prisma from '../db/prisma.js';
import { AccessService } from './access.service.js';
import { Actor } from '../types/auth.js';
import { NotFoundError, ValidationError, ConflictError } from '../errors/app-error.js';

function isUniqueConstraint(error: unknown, fields: string[]): boolean {
  const prismaError = error as { code?: string; meta?: { target?: string[] | string } };
  if (prismaError?.code !== 'P2002') return false;
  const target = prismaError.meta?.target;
  if (Array.isArray(target)) return fields.every((field) => target.includes(field));
  return typeof target === 'string' && fields.every((field) => target.includes(field));
}

export interface CreateContactLinkInput {
  crmInstanceId: string;
  crmContactId: string;
  contactName?: string;
  contactPhone?: string;
  contactEmail?: string;
}

export interface CreateInboxRouteInput {
  crmInstanceId: string;
  crmInboxId: string;
  inboxName?: string;
  isExclusive?: boolean;
}

export interface SetConversationContextInput {
  projectId: string;
  crmInstanceId: string;
  crmConversationId: string;
  crmContactId?: string;
  expiresInHours?: number;
}

export class CrmLinkService {
  /**
   * Vincula um contato do CRM a um Workspace de Projetos (E4.1-a/b).
   * Restrito a ADMIN do workspace.
   */
  static async createContactLink(
    workspaceId: string,
    data: CreateContactLinkInput,
    actor: Actor
  ) {
    await AccessService.assertCan(actor, 'manage_crm_links', { workspaceId });

    if (!data.crmInstanceId?.trim()) throw new ValidationError('crmInstanceId é obrigatório.');
    if (!data.crmContactId?.trim()) throw new ValidationError('crmContactId é obrigatório.');

    const workspace = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { id: true, isArchived: true, deletedAt: true },
    });

    if (!workspace || workspace.isArchived || workspace.deletedAt) {
      throw new ValidationError('Workspace não encontrado ou inativo.');
    }

    const existing = await prisma.workspaceContactLink.findUnique({
      where: {
        workspaceId_crmInstanceId_crmContactId: {
          workspaceId,
          crmInstanceId: data.crmInstanceId.trim(),
          crmContactId: data.crmContactId.trim(),
        },
      },
    });

    if (existing) {
      throw new ConflictError('Este contato do CRM já está vinculado a este Workspace.');
    }

    try {
      return await prisma.workspaceContactLink.create({
        data: {
          workspaceId,
          crmInstanceId: data.crmInstanceId.trim(),
          crmContactId: data.crmContactId.trim(),
          contactName: data.contactName?.trim() || null,
          contactPhone: data.contactPhone?.trim() || null,
          contactEmail: data.contactEmail?.trim() || null,
          createdByUserId: actor.id,
        },
      });
    } catch (error) {
      if (isUniqueConstraint(error, ['workspaceId', 'crmInstanceId', 'crmContactId'])) {
        throw new ConflictError('Este contato do CRM já está vinculado a este Workspace.');
      }
      throw error;
    }
  }

  /**
   * Lista vínculos de contatos de um Workspace.
   */
  static async listContactLinks(workspaceId: string, actor: Actor) {
    await AccessService.assertCan(actor, 'manage_crm_links', { workspaceId });

    return prisma.workspaceContactLink.findMany({
      where: { workspaceId },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Remove vínculo de contato.
   */
  static async deleteContactLink(id: string, actor: Actor) {
    const link = await prisma.workspaceContactLink.findUnique({ where: { id } });
    if (!link) throw new NotFoundError('Vínculo de contato não encontrado.');

    await AccessService.assertCan(actor, 'manage_crm_links', { workspaceId: link.workspaceId });

    await prisma.workspaceContactLink.delete({ where: { id } });
    return { success: true };
  }

  /**
   * Configura rota de inbox do CRM para um Workspace (E4.1-a/b).
   */
  static async createInboxRoute(
    workspaceId: string,
    data: CreateInboxRouteInput,
    actor: Actor
  ) {
    await AccessService.assertCan(actor, 'manage_crm_links', { workspaceId });

    if (!data.crmInstanceId?.trim()) throw new ValidationError('crmInstanceId é obrigatório.');
    if (!data.crmInboxId?.trim()) throw new ValidationError('crmInboxId é obrigatório.');

    const workspace = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { id: true, isArchived: true, deletedAt: true },
    });

    if (!workspace || workspace.isArchived || workspace.deletedAt) {
      throw new ValidationError('Workspace não encontrado ou inativo.');
    }

    return prisma.workspaceInboxRoute.upsert({
      where: {
        workspaceId_crmInstanceId_crmInboxId: {
          workspaceId,
          crmInstanceId: data.crmInstanceId.trim(),
          crmInboxId: data.crmInboxId.trim(),
        },
      },
      create: {
        workspaceId,
        crmInstanceId: data.crmInstanceId.trim(),
        crmInboxId: data.crmInboxId.trim(),
        inboxName: data.inboxName?.trim() || null,
        isExclusive: data.isExclusive !== false,
        createdByUserId: actor.id,
      },
      update: {
        inboxName: data.inboxName?.trim() || null,
        isExclusive: data.isExclusive !== false,
      },
    });
  }

  /**
   * Lista rotas de inbox de um Workspace.
   */
  static async listInboxRoutes(workspaceId: string, actor: Actor) {
    await AccessService.assertCan(actor, 'manage_crm_links', { workspaceId });

    return prisma.workspaceInboxRoute.findMany({
      where: { workspaceId },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Remove rota de inbox.
   */
  static async deleteInboxRoute(id: string, actor: Actor) {
    const route = await prisma.workspaceInboxRoute.findUnique({ where: { id } });
    if (!route) throw new NotFoundError('Rota de inbox não encontrada.');

    await AccessService.assertCan(actor, 'manage_crm_links', { workspaceId: route.workspaceId });

    await prisma.workspaceInboxRoute.delete({ where: { id } });
    return { success: true };
  }

  /**
   * Fixa o contexto de projeto para uma conversa específica do CRM.
   */
  static async setConversationContext(
    workspaceId: string,
    data: SetConversationContextInput,
    actor: Actor
  ) {
    await AccessService.assertCan(actor, 'manage_crm_links', { workspaceId });

    const project = await prisma.project.findFirst({
      where: { id: data.projectId, workspaceId, isArchived: false, deletedAt: null },
    });

    if (!project) {
      throw new ValidationError('Projeto de destino não encontrado ou inativo no workspace.');
    }

    const expiresAt = data.expiresInHours
      ? new Date(Date.now() + data.expiresInHours * 60 * 60 * 1000)
      : new Date(Date.now() + 24 * 60 * 60 * 1000); // Padrão 24 horas

    const key = {
      crmInstanceId: data.crmInstanceId.trim(),
      crmConversationId: data.crmConversationId.trim(),
    };
    const update = {
      projectId: project.id,
      crmContactId: data.crmContactId?.trim() || null,
      active: true,
      expiresAt,
    };

    // Atualização condicional: a chave CRM é global, mas só o workspace dono pode alterá-la.
    const updated = await prisma.conversationProjectContext.updateMany({
      where: { ...key, workspaceId },
      data: update,
    });
    if (updated.count > 0) {
      return prisma.conversationProjectContext.findUniqueOrThrow({
        where: { crmInstanceId_crmConversationId: key },
      });
    }

    try {
      return await prisma.conversationProjectContext.create({
        data: {
          workspaceId,
          projectId: project.id,
          ...key,
          crmContactId: data.crmContactId?.trim() || null,
          active: true,
          expiresAt,
          createdByUserId: actor.id,
        },
      });
    } catch (error) {
      if (isUniqueConstraint(error, ['crmInstanceId', 'crmConversationId'])) {
        throw new ConflictError('Esta conversa já está vinculada a outro workspace.');
      }
      throw error;
    }
  }

  /**
   * Diagnóstico administrativo de vínculos CRM (E4.1-c):
   * Identifica ambiguidades (contatos vinculados a mais de um workspace ativo),
   * rotas de inboxes compartilhadas e vínculos órfãos com workspaces/projetos arquivados.
   */
  static async getDiagnostics(workspaceId: string, actor: Actor) {
    await AccessService.assertCan(actor, 'manage_crm_links', { workspaceId });

    // 1. Contatos vinculados a este workspace que também têm vínculos em outros workspaces
    const linksInWorkspace = await prisma.workspaceContactLink.findMany({
      where: { workspaceId },
      select: { crmInstanceId: true, crmContactId: true, contactName: true, contactPhone: true },
    });

    const contactKeys = [...new Map(linksInWorkspace.map((link) => [
      `${link.crmInstanceId}\u0000${link.crmContactId}`,
      { crmInstanceId: link.crmInstanceId, crmContactId: link.crmContactId },
    ])).values()];
    const allLinksForTheseContacts = contactKeys.length ? await prisma.workspaceContactLink.findMany({
      where: {
        OR: contactKeys,
      },
      include: {
        workspace: { select: { id: true, name: true, isArchived: true, deletedAt: true } },
      },
    }) : [];

    const candidateWorkspaceIds = [...new Set(allLinksForTheseContacts.map((link) => link.workspaceId))];
    const authorizationChecks = await Promise.all(candidateWorkspaceIds.map(async (candidateWorkspaceId) => ({
      workspaceId: candidateWorkspaceId,
      decision: await AccessService.can(actor, 'read_workspace', { workspaceId: candidateWorkspaceId }),
    })));
    const authorizedWorkspaceIds = new Set(
      authorizationChecks.filter((check) => check.decision.allowed).map((check) => check.workspaceId)
    );

    const contactAmbiguities: Array<{
      crmContactId: string;
      contactName?: string | null;
      workspaces: Array<{ id: string; name: string }>;
    }> = [];

    const groupedByContact = new Map<string, Map<string, { id: string; name: string }>>();
    for (const l of allLinksForTheseContacts) {
      if (l.workspace.isArchived || l.workspace.deletedAt || !authorizedWorkspaceIds.has(l.workspace.id)) continue;
      const key = `${l.crmInstanceId}\u0000${l.crmContactId}`;
      const arr = groupedByContact.get(key) || new Map<string, { id: string; name: string }>();
      arr.set(l.workspace.id, { id: l.workspace.id, name: l.workspace.name });
      groupedByContact.set(key, arr);
    }

    for (const [key, wsById] of groupedByContact.entries()) {
      const [instanceId, contactId] = key.split('\u0000');
      const wsList = [...wsById.values()];
      if (wsList.length > 1) {
        const item = linksInWorkspace.find((l) => l.crmInstanceId === instanceId && l.crmContactId === contactId);
        contactAmbiguities.push({
          crmContactId: contactId,
          contactName: item?.contactName,
          workspaces: wsList,
        });
      }
    }

    // 2. Inboxes não exclusivas
    const nonExclusiveInboxRoutes = await prisma.workspaceInboxRoute.findMany({
      where: { workspaceId, isExclusive: false },
      select: { id: true, crmInboxId: true, inboxName: true, isExclusive: true },
    });

    // 3. Contextos de conversa expirados ou órfãos
    const invalidContexts = await prisma.conversationProjectContext.findMany({
      where: {
        workspaceId,
        OR: [
          { active: false },
          { expiresAt: { lt: new Date() } },
          { project: { isArchived: true } },
          { project: { deletedAt: { not: null } } },
          { project: { workspace: { isArchived: true } } },
          { project: { workspace: { deletedAt: { not: null } } } },
          { workspace: { isArchived: true } },
          { workspace: { deletedAt: { not: null } } },
        ],
      },
      include: {
        workspace: { select: { id: true, name: true, isArchived: true, deletedAt: true } },
        project: {
          select: {
            id: true, name: true, isArchived: true, deletedAt: true,
            workspace: { select: { id: true, name: true, isArchived: true, deletedAt: true } },
          },
        },
      },
    });

    return {
      contactAmbiguities,
      nonExclusiveInboxRoutes,
      invalidContextsCount: invalidContexts.length,
      invalidContexts,
    };
  }
}
