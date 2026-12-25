import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import prisma from '../src/db/prisma.js';
import { TaskService } from '../src/services/task.service.js';
import type { UserActor } from '../src/types/auth.js';

async function waitForLockBarrier(observer: PrismaClient, blockerPid: number): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const rows = await observer.$queryRaw<Array<{ pid: number }>>`
      SELECT a.pid FROM pg_stat_activity a
      WHERE a.datname = current_database()
        AND a.wait_event_type = 'Lock'
        AND ${blockerPid} = ANY(pg_blocking_pids(a.pid))
    `;
    if (rows.length) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Barreira de lock não observada para blockerPid=${blockerPid}`);
}

describe('PATCH parcial de comentário sob concorrência', () => {
  const holder = new PrismaClient();
  const observer = new PrismaClient();
  let workspaceId = '';
  let actor: UserActor;
  let projectId = '';
  let taskId = '';

  beforeAll(async () => {
    const ws = await prisma.workspace.findFirst({
      where: { slug: 'operacao-principal', isArchived: false, deletedAt: null },
      include: { members: { where: { status: 'ACTIVE', role: 'ADMIN' }, take: 1 } },
    });
    if (!ws?.members[0]) throw new Error('Seed operacao-principal ausente.');
    workspaceId = ws.id;
    actor = {
      type: 'user', id: ws.members[0].userId, name: ws.members[0].name,
      email: ws.members[0].email, role: 'ADMIN', tokenWorkspaceId: ws.id,
    };
    const unique = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const project = await prisma.project.create({
      data: {
        workspaceId, name: `Comment race ${unique}`, slug: `comment-race-${unique}`,
        key: `C${Math.floor(Math.random() * 899 + 100)}`,
        columns: { create: [{ name: 'Aberta', position: 0, isDoneColumn: false }] },
      },
      include: { columns: true },
    });
    projectId = project.id;
    const counter = await prisma.project.update({ where: { id: project.id }, data: { taskCounter: { increment: 1 } }, select: { taskCounter: true } });
    const task = await prisma.task.create({
      data: { workspaceId, projectId, columnId: project.columns[0].id, taskNumber: counter.taskCounter, title: 'Comment race' },
    });
    taskId = task.id;
  });

  afterAll(async () => {
    if (projectId) await prisma.project.deleteMany({ where: { id: projectId } });
    await holder.$disconnect();
    await observer.$disconnect();
  });

  async function holdTaskAndRun(updateComment: (commentId: string) => Promise<unknown>, writeWhileLocked: (commentId: string) => Promise<void>) {
    const comment = await TaskService.addComment(taskId, '<p>Texto inicial</p>', actor, undefined, { bodyFormat: 'HTML' });
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let reportPid!: (pid: number) => void;
    const pidReady = new Promise<number>((resolve) => { reportPid = resolve; });
    const holderTx = holder.$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
      await tx.$queryRaw`SELECT "id" FROM "tasks" WHERE "id" = ${taskId} FOR UPDATE`;
      reportPid(pid);
      await released;
      await writeWhileLocked(comment.id);
    });
    const blockerPid = await pidReady;
    const patchPromise = updateComment(comment.id);
    const patchAssertion = expect(patchPromise);
    await waitForLockBarrier(observer, blockerPid);
    release();
    await holderTx;
    return { comment, patchAssertion };
  }

  it('PATCH só com anexos mantém texto atualizado durante a espera pela trava', async () => {
    const attachment = await prisma.attachment.create({
      data: {
        workspaceId, taskId, isInternal: true, storageKey: `test/${taskId}-partial-patch.txt`,
        filename: 'partial-patch.txt', mimeType: 'text/plain', sizeBytes: 5,
        hashSha256: 'c'.repeat(64), uploadedById: actor.id,
      },
    });
    try {
      const { comment, patchAssertion } = await holdTaskAndRun(
        (id) => TaskService.updateComment(id, undefined, actor, undefined, { bodyFormat: 'HTML', attachmentIds: [attachment.id] }),
        async (id) => { await holder.comment.update({ where: { id }, data: { content: '<p>Texto concorrente</p>' } }); },
      );
      await patchAssertion.resolves.toMatchObject({ content: 'Texto concorrente' });
      const saved = await prisma.comment.findUniqueOrThrow({ where: { id: comment.id }, include: { attachments: true } });
      expect(saved.content).toBe('<p>Texto concorrente</p>');
      expect(saved.attachments.map((item) => item.id)).toEqual([attachment.id]);
    } finally {
      await prisma.attachment.deleteMany({ where: { id: attachment.id } });
    }
  });

  it('devolve 404 quando a nota é excluída enquanto o PATCH espera pela trava', async () => {
    const { patchAssertion } = await holdTaskAndRun(
      (id) => TaskService.updateComment(id, undefined, actor, undefined, { bodyFormat: 'HTML', attachmentIds: [] }),
      async (id) => { await holder.comment.delete({ where: { id } }); },
    );
    await patchAssertion.rejects.toMatchObject({ statusCode: 404 });
  });

  it('sanitiza o texto Markdown legado ao converter para HTML sem enviar content', async () => {
    const comment = await TaskService.addComment(taskId, 'texto inicial', actor);
    await prisma.comment.update({
      where: { id: comment.id },
      data: { bodyFormat: 'MARKDOWN', content: '<img src=x onerror=alert(1)>texto' },
    });

    const updated = await TaskService.updateComment(comment.id, undefined, actor, undefined, { bodyFormat: 'HTML' });
    const saved = await prisma.comment.findUniqueOrThrow({ where: { id: comment.id } });
    expect(updated.bodyFormat).toBe('HTML');
    expect(saved.content).toBe('texto');
    expect(saved.content).not.toContain('onerror');
    expect(saved.content).not.toContain('<img');
  });

  it('converte e sanitiza o texto Markdown mais recente depois de esperar pela trava', async () => {
    const { comment, patchAssertion } = await holdTaskAndRun(
      (id) => TaskService.updateComment(id, undefined, actor, undefined, { bodyFormat: 'HTML' }),
      async (id) => {
        await holder.comment.update({
          where: { id },
          data: { bodyFormat: 'MARKDOWN', content: '<img src=x onerror=alert(1)>texto mais novo' },
        });
      },
    );
    await patchAssertion.resolves.toMatchObject({ bodyFormat: 'HTML', content: 'texto mais novo' });
    const saved = await prisma.comment.findUniqueOrThrow({ where: { id: comment.id } });
    expect(saved.bodyFormat).toBe('HTML');
    expect(saved.content).toBe('texto mais novo');
    expect(saved.content).not.toContain('onerror');
    expect(saved.content).not.toContain('<img');
  });
});
