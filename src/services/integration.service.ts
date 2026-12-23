import crypto from 'node:crypto';
import prisma from '../db/prisma.js';
import { NotFoundError, ValidationError } from '../errors/app-error.js';
import { AccessService } from './access.service.js';
import { Actor } from '../types/auth.js';

export class IntegrationService {
  private static readonly tools = new Set(['list_workspaces', 'list_projects', 'list_tasks', 'get_task', 'create_task', 'update_task', 'create_task_share', 'resolve_workspace']);
  private static async requireAdmin(actor: Actor, workspaceId: string) {
    const membership = await AccessService.getMembership(workspaceId, actor);
    if (!membership || !membership.active || membership.role !== 'ADMIN') {
      throw new NotFoundError('Workspace não encontrado ou sem autorização para gerenciar integrações.');
    }
  }

  /**
   * Cria um ServicePrincipal com identidade própria de automação/serviço.
   */
  static async createPrincipal(actor: Actor, data: { workspaceId: string; name: string; description?: string }) {
    if (!data.name?.trim()) throw new ValidationError('Nome do ServicePrincipal é obrigatório.');
    const workspace = await prisma.workspace.findUnique({ where: { id: data.workspaceId } });
    if (!workspace || workspace.deletedAt || workspace.isArchived) throw new NotFoundError('Workspace não encontrado ou inativo.');
    await this.requireAdmin(actor, workspace.id);

    return prisma.servicePrincipal.create({
      data: {
        name: data.name.trim(),
        ownerWorkspaceId: workspace.id,
        description: data.description?.trim(),
        isActive: true,
      },
    });
  }

  /**
   * Emite uma nova credencial com segredo aleatório de alta entropia.
   * O segredo é devolvido uma única vez; no banco apenas o SHA-256 é armazenado (E1.7-a).
   */
  static async issueCredential(actor: Actor, principalId: string, expiresInDays = 90) {
    if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 365) throw new ValidationError('expiresInDays deve ser inteiro entre 1 e 365.');
    const principal = await prisma.servicePrincipal.findUnique({ where: { id: principalId } });
    if (!principal?.ownerWorkspaceId || !principal.isActive) throw new NotFoundError('ServicePrincipal não encontrado, inativo ou sem workspace proprietário.');
    await this.requireAdmin(actor, principal.ownerWorkspaceId);

    const keyPrefix = `sp_${crypto.randomBytes(4).toString('hex')}`;
    const rawSecret = crypto.randomBytes(32).toString('base64url');
    const secretHash = crypto.createHash('sha256').update(rawSecret).digest('hex');
    const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000);

    const credential = await prisma.serviceCredential.create({
      data: {
        principalId: principal.id,
        keyPrefix,
        secretHash,
        expiresAt,
      },
    });

    const fullKey = `${keyPrefix}_${rawSecret}`;

    return {
      credentialId: credential.id,
      principalId: principal.id,
      keyPrefix,
      secretKey: fullKey, // Apenas exibido nesta resposta de emissão
      expiresAt,
    };
  }

  /**
   * Revoga uma credencial de serviço.
   */
  static async revokeCredential(actor: Actor, credentialId: string) {
    const cred = await prisma.serviceCredential.findUnique({ where: { id: credentialId }, include: { principal: { select: { ownerWorkspaceId: true } } } });
    if (!cred?.principal.ownerWorkspaceId) throw new NotFoundError('Credencial não encontrada ou sem workspace proprietário.');
    await this.requireAdmin(actor, cred.principal.ownerWorkspaceId);

    return prisma.serviceCredential.update({
      where: { id: credentialId },
      data: { revokedAt: new Date() },
    });
  }

  /**
   * Concede acesso explícito (Grant) a um workspace/projeto com ferramentas e campos permitidos.
   */
  static async createGrant(
    actor: Actor,
    principalId: string,
    data: {
      workspaceId: string;
      projectId?: string;
      tools: string[];
      allowedFields?: string[];
      mode?: string;
      canShare?: boolean;
      expiresInDays?: number;
    }
  ) {
    const principal = await prisma.servicePrincipal.findUnique({ where: { id: principalId } });
    if (!principal?.ownerWorkspaceId || !principal.isActive) throw new NotFoundError('ServicePrincipal não encontrado, inativo ou sem workspace proprietário.');
    if (!Array.isArray(data.tools) || data.tools.length < 1 || data.tools.some((tool) => !this.tools.has(tool))) throw new ValidationError('A lista contém ferramenta inválida ou vazia.');
    if (data.expiresInDays !== undefined && (!Number.isInteger(data.expiresInDays) || data.expiresInDays < 1 || data.expiresInDays > 365)) throw new ValidationError('expiresInDays deve ser inteiro entre 1 e 365.');
    if (data.mode !== undefined && !['internal', 'autonomous', 'operator_assist', 'customer_agent'].includes(data.mode)) throw new ValidationError('mode inválido.');
    await this.requireAdmin(actor, principal.ownerWorkspaceId);

    const workspace = await prisma.workspace.findUnique({ where: { id: data.workspaceId } });
    if (!workspace || workspace.deletedAt || workspace.isArchived) throw new NotFoundError('Workspace não encontrado ou inativo.');
    await this.requireAdmin(actor, workspace.id);
    if (data.projectId) {
      const project = await prisma.project.findUnique({ where: { id: data.projectId }, select: { id: true, workspaceId: true, isArchived: true, deletedAt: true } });
      if (!project || project.workspaceId !== workspace.id || project.isArchived || project.deletedAt) throw new ValidationError('O projeto deve estar ativo e pertencer ao workspace concedido.');
    }

    const expiresAt = data.expiresInDays
      ? new Date(Date.now() + data.expiresInDays * 24 * 60 * 60 * 1000)
      : null;

    return prisma.integrationGrant.create({
      data: {
        principalId: principal.id,
        workspaceId: workspace.id,
        projectId: data.projectId || null,
        tools: data.tools || [],
        allowedFields: data.allowedFields || [],
        mode: data.mode || 'internal',
        canShare: Boolean(data.canShare),
        expiresAt,
      },
    });
  }

  /**
   * Revoga um grant concedido.
   */
  static async revokeGrant(actor: Actor, grantId: string) {
    const grant = await prisma.integrationGrant.findUnique({ where: { id: grantId }, include: { principal: { select: { ownerWorkspaceId: true } } } });
    if (!grant?.principal.ownerWorkspaceId) throw new NotFoundError('Grant de integração não encontrado ou sem workspace proprietário.');
    await this.requireAdmin(actor, grant.principal.ownerWorkspaceId);
    await this.requireAdmin(actor, grant.workspaceId);

    return prisma.integrationGrant.update({
      where: { id: grantId },
      data: { revokedAt: new Date() },
    });
  }

  /**
   * Autentica uma credencial de serviço por chave `sp_..._...` (E1.7-b).
   */
  static async authenticateKey(rawKey: string) {
    if (!rawKey || !rawKey.startsWith('sp_')) return null;

    const parts = rawKey.split('_');
    if (parts.length < 3) return null;

    const prefix = `${parts[0]}_${parts[1]}`;
    const secret = parts.slice(2).join('_');
    const secretHash = crypto.createHash('sha256').update(secret).digest('hex');

    const cred = await prisma.serviceCredential.findFirst({
      where: {
        keyPrefix: prefix,
        secretHash,
        revokedAt: null,
        expiresAt: { gt: new Date() },
        principal: { isActive: true, ownerWorkspaceId: { not: null } },
      },
      include: {
        principal: {
          include: {
            grants: {
              where: {
                revokedAt: null,
                OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
              },
            },
          },
        },
      },
    });

    if (!cred) return null;

    return {
      principal: cred.principal,
      grants: cred.principal.grants,
    };
  }
}
