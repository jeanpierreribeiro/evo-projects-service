import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import prisma from '../src/db/prisma.js';
import { FollowUpService } from '../src/services/follow-up.service.js';
import { TaskService } from '../src/services/task.service.js';
import { TransferService } from '../src/services/transfer.service.js';
import { UserActor } from '../src/types/auth.js';

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitForLockBarrier(
  observer: PrismaClient,
  blockerPid: number,
  timeoutMs = 5000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await observer.$queryRaw<Array<{ pid: number; wait_event_type: string | null }>>`
      SELECT a.pid, a.wait_event_type
      FROM pg_stat_activity a
      WHERE a.datname = current_database()
        AND a.wait_event_type = 'Lock'
        AND ${blockerPid} = ANY(pg_blocking_pids(a.pid))
    `;
    if (rows.length > 0) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`Barreira de lock não observada em ${timeoutMs}ms para blockerPid=${blockerPid}`);
}

describe('PJ39 corridas com duas conexões e barreira observável', () => {
  const holder = new PrismaClient();
  const observer = new PrismaClient();

  let workspaceId = '';
  let actor: UserActor;
  const createdProjectIds: string[] = [];

  beforeAll(async () => {
    const ws = await prisma.workspace.findFirst({
      where: { slug: 'operacao-principal', isArchived: false, deletedAt: null },
      include: { members: { where: { status: 'ACTIVE', role: 'ADMIN' }, take: 1 } },
    });
    if (!ws?.members[0]) throw new Error('Seed operacao-principal ausente.');
    workspaceId = ws.id;
    actor = {
      type: 'user',
      id: ws.members[0].userId,
      name: ws.members[0].name,
      email: ws.members[0].email,
      role: 'ADMIN',
      tokenWorkspaceId: workspaceId,
    };
  });

  afterAll(async () => {
    if (createdProjectIds.length > 0) {
      await prisma.project.deleteMany({ where: { id: { in: createdProjectIds } } }).catch(() => undefined);
    }
    await holder.$disconnect();
    await observer.$disconnect();
  });

  async function createProjectWithColumns(suffix: string) {
    const unique = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${suffix}`;
    const project = await prisma.project.create({
      data: {
        workspaceId,
        name: `Race Proj ${unique}`,
        slug: `race-proj-${unique}`,
        key: `R${Math.floor(Math.random() * 899 + 100)}`,
        columns: {
          create: [
            { name: 'Aberta', position: 0, isDoneColumn: false },
            { name: 'Concluída', position: 1, isDoneColumn: true },
          ],
        },
      },
      include: { columns: { orderBy: { position: 'asc' } } },
    });
    createdProjectIds.push(project.id);
    return {
      project,
      openColumn: project.columns[0],
      doneColumn: project.columns[1],
    };
  }

  async function createTask(projectId: string, columnId: string, title: string) {
    return prisma.$transaction(async (tx) => {
      const p = await tx.project.update({
        where: { id: projectId },
        data: { taskCounter: { increment: 1 } },
        select: { taskCounter: true },
      });
      return tx.task.create({
        data: { workspaceId, projectId, columnId, taskNumber: p.taskCounter, title },
      });
    });
  }

  it('reabrir × mover para concluída: reabertura espera trava da tarefa e falha com TASK_COMPLETED', async () => {
    const { project, openColumn, doneColumn } = await createProjectWithColumns('reopen-move');
    const task = await createTask(project.id, openColumn.id, 'Reabrir x Mover');
    const created = await FollowUpService.create(
      task.id,
      { title: 'Atividade concluída', dueAt: '2026-12-30T12:00:00.000Z', completed: true },
      actor
    );

    const locked = createDeferred<number>();
    const release = createDeferred<void>();

    const holderTx = holder.$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
      await tx.$queryRaw`SELECT "id" FROM "tasks" WHERE "id" = ${task.id} FOR UPDATE`;
      locked.resolve(pid);
      await release.promise;
      await tx.$executeRaw`
        UPDATE "tasks"
        SET "columnId" = ${doneColumn.id}, "completedAt" = NOW(), "version" = "version" + 1
        WHERE "id" = ${task.id}
      `;
    });

    const blockerPid = await locked.promise;
    const reopenPromise = FollowUpService.transition(task.id, created.id, created.version, 'reopen', actor);
    const reopenAssertion = expect(reopenPromise).rejects.toMatchObject({ statusCode: 409, code: 'TASK_COMPLETED' });

    await waitForLockBarrier(observer, blockerPid);
    release.resolve();

    await holderTx;
    await reopenAssertion;
  });

  it('reabrir × transferir: reabertura espera trava do projeto, retenta no novo projeto e falha com TASK_COMPLETED', async () => {
    const source = await createProjectWithColumns('reopen-transfer-src');
    const target = await createProjectWithColumns('reopen-transfer-dst');
    const task = await createTask(source.project.id, source.openColumn.id, 'Reabrir x Transferir');
    const created = await FollowUpService.create(
      task.id,
      { title: 'Atividade para transferir', dueAt: '2026-12-30T12:00:00.000Z', completed: true },
      actor
    );

    const locked = createDeferred<number>();
    const release = createDeferred<void>();

    const holderTx = holder.$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
      await tx.$queryRaw`SELECT "id" FROM "projects" WHERE "id" = ${source.project.id} FOR UPDATE`;
      locked.resolve(pid);
      await release.promise;
      const dest = await tx.project.update({
        where: { id: target.project.id },
        data: { taskCounter: { increment: 1 } },
        select: { taskCounter: true },
      });
      await tx.$executeRaw`
        UPDATE "tasks"
        SET "projectId" = ${target.project.id},
            "columnId" = ${target.doneColumn.id},
            "taskNumber" = ${dest.taskCounter},
            "completedAt" = NOW(),
            "version" = "version" + 1
        WHERE "id" = ${task.id}
      `;
    });

    const blockerPid = await locked.promise;
    const reopenPromise = FollowUpService.transition(task.id, created.id, created.version, 'reopen', actor);
    const reopenAssertion = expect(reopenPromise).rejects.toMatchObject({ statusCode: 409, code: 'TASK_COMPLETED' });

    await waitForLockBarrier(observer, blockerPid);
    release.resolve();

    await holderTx;
    await reopenAssertion;
  });

  it('criar × arquivar projeto: criação espera trava do projeto e falha com TASK_CLOSED', async () => {
    const { project, openColumn } = await createProjectWithColumns('create-archive');
    const task = await createTask(project.id, openColumn.id, 'Criar x Arquivar');

    const locked = createDeferred<number>();
    const release = createDeferred<void>();

    const holderTx = holder.$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
      await tx.$executeRaw`
        UPDATE "projects"
        SET "isArchived" = true, "archivedAt" = NOW(), "archivedById" = ${actor.id}
        WHERE "id" = ${project.id}
      `;
      locked.resolve(pid);
      await release.promise;
    });

    const blockerPid = await locked.promise;
    const createPromise = FollowUpService.create(
      task.id,
      { title: 'Não deve gravar em arquivado', dueAt: '2026-12-30T12:00:00.000Z' },
      actor
    );
    const createAssertion = expect(createPromise).rejects.toMatchObject({ statusCode: 409, code: 'TASK_CLOSED' });

    await waitForLockBarrier(observer, blockerPid);
    release.resolve();

    await holderTx;
    await createAssertion;
  });

  it('atividade × transferência sem impasse: ambas concluem na ordem comum de travas', async () => {
    const source = await createProjectWithColumns('activity-transfer-src');
    const target = await createProjectWithColumns('activity-transfer-dst');
    const task = await createTask(source.project.id, source.openColumn.id, 'Atividade x Transferência');

    const locked = createDeferred<number>();
    const release = createDeferred<void>();

    const holderTx = holder.$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
      await tx.$queryRaw`SELECT "id" FROM "workspaces" WHERE "id" = ${workspaceId} FOR SHARE`;
      await tx.$queryRaw`SELECT "id" FROM "projects" WHERE "id" = ${source.project.id} FOR SHARE`;
      locked.resolve(pid);
      await release.promise;
      await tx.$queryRaw`SELECT "id" FROM "tasks" WHERE "id" = ${task.id} FOR UPDATE`;
      const item = await tx.taskFollowUp.create({
        data: {
          workspaceId,
          taskId: task.id,
          originColumnId: source.openColumn.id,
          originColumnName: source.openColumn.name,
          title: 'Criada antes da transferência',
          dueAt: new Date('2026-12-30T12:00:00.000Z'),
          assigneeId: actor.id,
          assigneeName: actor.name,
          createdById: actor.id,
          createdByName: actor.name,
        },
      });
      await tx.activity.create({
        data: {
          workspaceId,
          projectId: source.project.id,
          taskId: task.id,
          actorType: 'user',
          actorId: actor.id,
          userName: actor.name,
          action: 'follow_up_created',
          details: { followUpId: item.id },
        },
      });
    });

    const blockerPid = await locked.promise;
    const transferPromise = TransferService.execute({
      taskId: task.id,
      targetProjectId: target.project.id,
      targetColumnId: target.openColumn.id,
      actor,
    });

    await waitForLockBarrier(observer, blockerPid);
    release.resolve();

    const [, transferred] = await Promise.all([holderTx, transferPromise]);
    expect(transferred.projectId).toBe(target.project.id);
    expect(await prisma.taskFollowUp.count({ where: { taskId: task.id } })).toBe(1);
  });

  it('upload × edição de comentário sem impasse: ambas concluem na ordem tarefa → comentário', async () => {
    const { project, openColumn } = await createProjectWithColumns('upload-comment');
    const task = await createTask(project.id, openColumn.id, 'Upload x Comentário');
    const comment = await prisma.comment.create({
      data: {
        taskId: task.id,
        userId: actor.id,
        userName: actor.name,
        content: 'Comentário inicial',
      },
    });

    const locked = createDeferred<number>();
    const release = createDeferred<void>();

    const holderTx = holder.$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
      await tx.$queryRaw`SELECT "id" FROM "tasks" WHERE "id" = ${task.id} FOR UPDATE`;
      locked.resolve(pid);
      await release.promise;
      await tx.$queryRaw`SELECT "id" FROM "comments" WHERE "id" = ${comment.id} FOR UPDATE`;
      await tx.attachment.create({
        data: {
          workspaceId,
          taskId: task.id,
          commentId: comment.id,
          isInternal: true,
          storageKey: `test/${Date.now()}-${Math.random()}.pdf`,
          filename: 'anexo.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 12,
          hashSha256: 'a'.repeat(64),
          uploadedById: actor.id,
        },
      });
    });

    const blockerPid = await locked.promise;
    const editPromise = TaskService.updateComment(comment.id, 'Comentário editado', actor);

    await waitForLockBarrier(observer, blockerPid);
    release.resolve();

    const [, updatedComment] = await Promise.all([holderTx, editPromise]);
    expect(updatedComment.content).toBe('Comentário editado');
    expect(updatedComment.attachments).toHaveLength(1);
  });

  it('duas atividades em projetos diferentes do mesmo workspace não esperam uma pela outra', async () => {
    const projA = await createProjectWithColumns('parallel-a');
    const projB = await createProjectWithColumns('parallel-b');
    const taskA = await createTask(projA.project.id, projA.openColumn.id, 'Tarefa Projeto A');
    const taskB = await createTask(projB.project.id, projB.openColumn.id, 'Tarefa Projeto B');

    const locked = createDeferred<number>();
    const release = createDeferred<void>();

    const holderTx = holder.$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
      await tx.$queryRaw`SELECT "id" FROM "workspaces" WHERE "id" = ${workspaceId} FOR SHARE`;
      await tx.$queryRaw`SELECT "id" FROM "projects" WHERE "id" = ${projA.project.id} FOR SHARE`;
      await tx.$queryRaw`SELECT "id" FROM "tasks" WHERE "id" = ${taskA.id} FOR UPDATE`;
      locked.resolve(pid);
      await release.promise;
    });

    const blockerPid = await locked.promise;
    const createdB = await FollowUpService.create(
      taskB.id,
      { title: 'Atividade independente em B', dueAt: '2026-12-30T12:00:00.000Z' },
      actor
    );
    expect(createdB.taskId).toBe(taskB.id);

    const blockedByHolder = await observer.$queryRaw<Array<{ pid: number }>>`
      SELECT a.pid
      FROM pg_stat_activity a
      WHERE a.datname = current_database()
        AND a.wait_event_type = 'Lock'
        AND ${blockerPid} = ANY(pg_blocking_pids(a.pid))
    `;
    expect(blockedByHolder).toHaveLength(0);

    release.resolve();
    await holderTx;
  });
});
