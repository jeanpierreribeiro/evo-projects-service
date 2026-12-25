import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import prisma from '../src/db/prisma.js';
import { FollowUpService } from '../src/services/follow-up.service.js';
import { IdempotencyService } from '../src/services/idempotency.service.js';
import { UserActor } from '../src/types/auth.js';

describe('PJ39 follow-ups: concorrência e vínculo de anexos', () => {
  let workspaceId: string;
  let projectId: string;
  let columnId: string;
  let taskId: string;
  let actor: UserActor;
  let sequence = 0;

  beforeAll(async () => {
    const workspace = await prisma.workspace.findFirst({
      where: { slug: 'operacao-principal', members: { some: { status: 'ACTIVE', role: 'ADMIN' } }, projects: { some: { columns: { some: {} } } } },
      include: { members: { where: { status: 'ACTIVE', role: 'ADMIN' }, take: 1 }, projects: { where: { isArchived: false, deletedAt: null }, orderBy: { createdAt: 'asc' }, include: { columns: { orderBy: { position: 'asc' }, take: 1 } }, take: 1 } },
    });
    if (!workspace?.members[0] || !workspace.projects[0]?.columns[0]) throw new Error('Seed de integração Projetos ausente.');
    workspaceId = workspace.id; projectId = workspace.projects[0].id; columnId = workspace.projects[0].columns[0].id;
    actor = { type: 'user', id: workspace.members[0].userId, name: workspace.members[0].name, email: workspace.members[0].email, role: 'ADMIN' };
    const task = await prisma.$transaction(async tx => {
      const project = await tx.project.update({ where: { id: projectId }, data: { taskCounter: { increment: 1 } }, select: { taskCounter: true } });
      return tx.task.create({ data: { workspaceId, projectId, columnId, taskNumber: project.taskCounter, title: `PJ39 concorrência ${Date.now()}` } });
    });
    taskId = task.id;
  });

  afterAll(async () => {
    if (taskId) await prisma.task.delete({ where: { id: taskId } }).catch(() => undefined);
  });

  const createFollowUp = (title: string) => FollowUpService.create(taskId, { title, dueAt: '2026-12-30T12:00:00.000Z' }, actor);

  it('serializa duas atividades tentando associar o mesmo anexo', async () => {
    const first = await createFollowUp('Primeira associação');
    const second = await createFollowUp('Segunda associação');
    const attachment = await prisma.attachment.create({ data: { workspaceId, taskId, isInternal: true, storageKey: `test/${Date.now()}-${Math.random()}.pdf`, filename: 'race.pdf', mimeType: 'application/pdf', sizeBytes: 1, hashSha256: '0'.repeat(64), uploadedById: actor.id } });
    const results = await Promise.allSettled([
      FollowUpService.update(taskId, first.id, { version: first.version, attachmentIds: [attachment.id] }, actor),
      FollowUpService.update(taskId, second.id, { version: second.version, attachmentIds: [attachment.id] }, actor),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    const stored = await prisma.attachment.findUniqueOrThrow({ where: { id: attachment.id } });
    expect(stored.followUpId).toBeTruthy();
    expect(stored.isInternal).toBe(true);
  });

  it('conclui ou edita uma atividade com versão única sob concorrência', async () => {
    const item = await createFollowUp('Corrida conclusão e edição');
    const results = await Promise.allSettled([
      FollowUpService.update(taskId, item.id, { version: item.version, title: 'Título concorrente' }, actor),
      FollowUpService.transition(taskId, item.id, item.version, 'complete', actor),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
  });

  it('reproduz uma criação idempotente enviada em paralelo sem duplicar atividade', async () => {
    sequence += 1;
    const key = `pj39-concurrent-${Date.now()}-${sequence}`;
    const scope = IdempotencyService.buildScopeKey(actor.id, workspaceId, `create_follow_up:${taskId}`, key);
    const body = { title: 'Chave concorrente', dueAt: '2026-12-30T12:00:00.000Z' };
    const results = await Promise.all([1, 2].map(() => IdempotencyService.runIdempotent(scope, body, async tx => ({ statusCode: 201, result: { data: await FollowUpService.create(taskId, body, actor, tx) } }))));
    expect(results.filter(result => result.fromCache)).toHaveLength(1);
    expect(results[0].result.data.id).toBe(results[1].result.data.id);
    expect(await prisma.taskFollowUp.count({ where: { taskId, title: body.title } })).toBe(1);
  });
});
