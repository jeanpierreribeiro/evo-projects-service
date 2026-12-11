import prisma from '../db/prisma.js';
import { AccessService } from './access.service.js';
import { Actor } from '../types/auth.js';

export class ProjectPreferenceService {
  static async get(projectId: string, actor: Actor) {
    await AccessService.getAuthorizedProject(projectId, actor, 'read_project');
    const preference = await prisma.projectUserPreference.findUnique({
      where: { projectId_userId: { projectId, userId: actor.id } },
    });

    return {
      projectId,
      collapsedColumnIds: preference?.collapsedColumnIds ?? [],
      updatedAt: preference?.updatedAt.toISOString() ?? null,
    };
  }

  static async upsert(projectId: string, collapsedColumnIds: string[], actor: Actor) {
    const project = await AccessService.getAuthorizedProject(projectId, actor, 'read_project');
    const columns = await prisma.column.findMany({
      where: { projectId: project.id, id: { in: collapsedColumnIds } },
      select: { id: true },
    });
    const validIds = new Set(columns.map((column) => column.id));
    const filteredIds = [...new Set(collapsedColumnIds)].filter((id) => validIds.has(id));
    const preference = await prisma.projectUserPreference.upsert({
      where: { projectId_userId: { projectId, userId: actor.id } },
      create: { projectId, userId: actor.id, collapsedColumnIds: filteredIds },
      update: { collapsedColumnIds: filteredIds },
    });

    return {
      projectId,
      collapsedColumnIds: preference.collapsedColumnIds,
      updatedAt: preference.updatedAt.toISOString(),
    };
  }
}
