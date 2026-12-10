import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import prisma from '../src/db/prisma.js';
import { TaskService } from '../src/services/task.service.js';
import { NotificationService } from '../src/services/notification.service.js';
import { UserActor } from '../src/types/auth.js';

// PJ16 — atribuir uma tarefa notifica o novo responsável, sem duplicar e sem
// avisar o próprio autor da ação.

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

interface Fixture {
  workspaceId: string;
  projectId: string;
  actor: UserActor;
  assigneeA: string;
  assigneeB: string;
}

async function createFixture(): Promise<Fixture> {
  const workspace = await prisma.workspace.create({
    data: { name: `PJ16 ${RUN}`, slug: `pj16-${RUN}`, timezone: 'America/Sao_Paulo' },
  });

  const adminUserId = `pj16-${RUN}-admin`;
  const assigneeA = `pj16-${RUN}-resp-a`;
  const assigneeB = `pj16-${RUN}-resp-b`;

  const members: { userId: string; name: string; role: 'ADMIN' | 'MEMBER' }[] = [
    { userId: adminUserId, name: `Admin PJ16 ${RUN}`, role: 'ADMIN' },
    { userId: assigneeA, name: `Responsável A ${RUN}`, role: 'MEMBER' },
    { userId: assigneeB, name: `Responsável B ${RUN}`, role: 'MEMBER' },
  ];

  for (const member of members) {
    await prisma.workspaceMember.create({
      data: {
        workspaceId: workspace.id,
        userId: member.userId,
        email: `${member.userId}@teste.local`,
        name: member.name,
        role: member.role,
        status: 'ACTIVE',
      },
    });
  }

  const project = await prisma.project.create({
    data: {
      workspaceId: workspace.id,
      name: `Projeto PJ16 ${RUN}`,
      slug: `projeto-pj16-${RUN}`,
      key: `P16${RUN.slice(0, 2).toUpperCase()}`,
      taskCounter: 0,
    },
  });

  await prisma.column.create({
    data: { projectId: project.id, name: 'A fazer', position: 0 },
  });

  return {
    workspaceId: workspace.id,
    projectId: project.id,
    actor: {
      type: 'user',
      id: adminUserId,
      email: `${adminUserId}@teste.local`,
      name: `Admin PJ16 ${RUN}`,
      role: 'ADMIN',
    },
    assigneeA,
    assigneeB,
  };
}

async function destroyFixture(fixture: Fixture) {
  await prisma.activity.deleteMany({ where: { workspaceId: fixture.workspaceId } });
  await prisma.notification.deleteMany({ where: { workspaceId: fixture.workspaceId } });
  await prisma.task.deleteMany({ where: { workspaceId: fixture.workspaceId } });
  await prisma.project.deleteMany({ where: { workspaceId: fixture.workspaceId } });
  await prisma.workspaceMember.deleteMany({ where: { workspaceId: fixture.workspaceId } });
  await prisma.workspace.delete({ where: { id: fixture.workspaceId } });
}

const notificationsOf = (workspaceId: string, userId: string) =>
  prisma.notification.findMany({
    where: { workspaceId, userId },
    orderBy: { createdAt: 'asc' },
  });

describe('PJ16 - Notificação de atribuição de tarefa', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await createFixture();
  });

  afterAll(async () => {
    await destroyFixture(fixture);
  });

  it('notifica o novo responsável ao criar a tarefa com responsável', async () => {
    const task = await TaskService.createTask(
      fixture.projectId,
      { title: 'Preparar proposta comercial', assigneeId: fixture.assigneeA },
      fixture.actor
    );

    const notifications = await notificationsOf(fixture.workspaceId, fixture.assigneeA);
    const daTarefa = notifications.filter((n) => n.taskId === task.id);

    expect(daTarefa).toHaveLength(1);
    expect(daTarefa[0].type).toBe('assignment');
    expect(daTarefa[0].title).toBe('Você é o responsável por uma tarefa');
    expect(daTarefa[0].content).toContain('Preparar proposta comercial');
    expect(daTarefa[0].content).toContain(fixture.actor.name as string);
    expect(daTarefa[0].dedupKey).toBe(`task-assigned:${task.id}:1`);
    expect(daTarefa[0].isRead).toBe(false);
  });

  it('não notifica o autor da ação quando ele é o próprio responsável', async () => {
    const task = await TaskService.createTask(
      fixture.projectId,
      { title: 'Tarefa do próprio autor', assigneeId: fixture.actor.id },
      fixture.actor
    );

    const doAutor = await notificationsOf(fixture.workspaceId, fixture.actor.id);
    expect(doAutor.filter((n) => n.taskId === task.id)).toHaveLength(0);
  });

  it('não notifica ninguém quando a tarefa é criada sem responsável', async () => {
    const task = await TaskService.createTask(
      fixture.projectId,
      { title: 'Tarefa sem responsável' },
      fixture.actor
    );

    const todas = await prisma.notification.findMany({
      where: { workspaceId: fixture.workspaceId, taskId: task.id },
    });
    expect(todas).toHaveLength(0);
  });

  it('não duplica a mesma atribuição (mesmo dedupKey, mesma versão)', async () => {
    const task = await TaskService.createTask(
      fixture.projectId,
      { title: 'Tarefa com atribuição repetida', assigneeId: fixture.assigneeB },
      fixture.actor
    );

    // Repete a mesma atribuição na mesma versão: a constraint única por
    // [workspaceId, userId, dedupKey] mantém uma única notificação.
    await NotificationService.notifyTaskAssignment({
      workspaceId: fixture.workspaceId,
      taskId: task.id,
      taskTitle: 'Tarefa com atribuição repetida',
      version: 1,
      assigneeId: fixture.assigneeB,
      actorId: fixture.actor.id,
      actorName: fixture.actor.name,
    });

    const daTarefa = (await notificationsOf(fixture.workspaceId, fixture.assigneeB)).filter(
      (n) => n.taskId === task.id
    );
    expect(daTarefa).toHaveLength(1);
    expect(daTarefa[0].dedupKey).toBe(`task-assigned:${task.id}:1`);
  });

  it('notifica o novo responsável ao trocar o responsável', async () => {
    const task = await TaskService.createTask(
      fixture.projectId,
      { title: 'Tarefa que troca de dono', assigneeId: fixture.assigneeA },
      fixture.actor
    );

    const anteriorA = (await notificationsOf(fixture.workspaceId, fixture.assigneeA)).filter(
      (n) => n.taskId === task.id
    );
    expect(anteriorA).toHaveLength(1);

    await TaskService.updateTask(task.id, { assigneeId: fixture.assigneeB }, fixture.actor);

    const doNovo = (await notificationsOf(fixture.workspaceId, fixture.assigneeB)).filter(
      (n) => n.taskId === task.id
    );
    expect(doNovo).toHaveLength(1);
    expect(doNovo[0].type).toBe('assignment');
    expect(doNovo[0].content).toContain('Tarefa que troca de dono');
    expect(doNovo[0].dedupKey).toBe(`task-assigned:${task.id}:2`);

    // O responsável anterior não ganha aviso novo pela troca.
    const depoisA = (await notificationsOf(fixture.workspaceId, fixture.assigneeA)).filter(
      (n) => n.taskId === task.id
    );
    expect(depoisA).toHaveLength(1);
  });

  it('volta a notificar quando o responsável muda de novo (versão nova)', async () => {
    const task = await TaskService.createTask(
      fixture.projectId,
      { title: 'Tarefa que volta para o primeiro dono', assigneeId: fixture.assigneeA },
      fixture.actor
    );
    await TaskService.updateTask(task.id, { assigneeId: fixture.assigneeB }, fixture.actor);
    await TaskService.updateTask(task.id, { assigneeId: fixture.assigneeA }, fixture.actor);

    const deA = (await notificationsOf(fixture.workspaceId, fixture.assigneeA)).filter(
      (n) => n.taskId === task.id
    );
    expect(deA).toHaveLength(2);
    expect(deA.map((n) => n.dedupKey).sort()).toEqual(
      [`task-assigned:${task.id}:1`, `task-assigned:${task.id}:3`].sort()
    );
  });

  it('atualização que não mexe no responsável não notifica', async () => {
    const task = await TaskService.createTask(
      fixture.projectId,
      { title: 'Tarefa que só muda de título', assigneeId: fixture.assigneeB },
      fixture.actor
    );

    const antes = (await notificationsOf(fixture.workspaceId, fixture.assigneeB)).filter(
      (n) => n.taskId === task.id
    );
    expect(antes).toHaveLength(1);

    await TaskService.updateTask(task.id, { title: 'Título novo' }, fixture.actor);

    const depois = (await notificationsOf(fixture.workspaceId, fixture.assigneeB)).filter(
      (n) => n.taskId === task.id
    );
    expect(depois).toHaveLength(1);
  });
});
