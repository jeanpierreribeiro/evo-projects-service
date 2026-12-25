import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import prisma from '../src/db/prisma.js';
import { AuthClient } from '../src/auth/auth-client.js';
import { createTestJwt } from './helpers/auth.js';

vi.mock('../src/auth/auth-client.js', () => ({ AuthClient: { validateToken: vi.fn() }, AuthServiceUnavailableError: class extends Error {} }));

describe('replay HTTP de atividade', () => {
  const app = buildApp();
  let taskId = '';
  let token = '';
  beforeAll(async () => {
    const workspace = await prisma.workspace.findFirst({
      where: { slug: 'operacao-principal', isArchived: false, deletedAt: null },
      include: {
        members: { where: { role: 'ADMIN', status: 'ACTIVE' }, take: 1 },
        projects: { where: { isArchived: false, deletedAt: null, columns: { some: { isDoneColumn: false } } }, include: { columns: { where: { isDoneColumn: false }, take: 1 } }, take: 1 },
      },
    });
    const member = workspace?.members[0];
    const project = workspace?.projects[0];
    const column = project?.columns[0];
    if (!workspace || !member || !project || !column) throw new Error('Seed operacao-principal ausente.');
    const counter = await prisma.project.update({ where: { id: project.id }, data: { taskCounter: { increment: 1 } }, select: { taskCounter: true } });
    const task = await prisma.task.create({ data: { workspaceId: workspace.id, projectId: project.id, columnId: column.id, taskNumber: counter.taskCounter, title: 'PJ39 replay HTTP' } });
    taskId = task.id;
    token = await createTestJwt({ sub: member.userId, email: member.email, name: member.name });
    vi.mocked(AuthClient.validateToken).mockResolvedValue({ valid: true, user: { id: member.userId, email: member.email, name: member.name } } as any);
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    if (taskId) {
      await prisma.idempotencyRecord.deleteMany({ where: { scopeKey: { contains: `create_follow_up:${taskId}:` } } });
      await prisma.task.delete({ where: { id: taskId } });
    }
  });

  it('retorna a versão editada, recusa corpo diferente e esconde atividade excluída', async () => {
    const url = `/api/v1/projects/tasks/${taskId}/follow-ups`;
    const headers = { authorization: `Bearer ${token}`, 'idempotency-key': `pj39-replay-${taskId}` };
    const payload = { title: 'Original', dueAt: '2026-12-30T12:00:00.000Z' };
    const created = await app.inject({ method: 'POST', url, headers, payload });
    expect(created.statusCode).toBe(201);
    const item = created.json().data;
    const changed = await app.inject({ method: 'PATCH', url: `${url}/${item.id}`, headers, payload: { version: item.version, title: 'Editada' } });
    expect(changed.statusCode).toBe(200);
    const replay = await app.inject({ method: 'POST', url, headers, payload });
    expect(replay.statusCode).toBe(201);
    expect(replay.json().data.title).toBe('Editada');
    const mismatch = await app.inject({ method: 'POST', url, headers, payload: { ...payload, title: 'Diferente' } });
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json().code).toBe('IDEMPOTENCY_KEY_REUSED');
    const removed = await app.inject({ method: 'DELETE', url: `${url}/${item.id}?version=${changed.json().data.version}`, headers });
    expect(removed.statusCode).toBe(204);
    const deletedReplay = await app.inject({ method: 'POST', url, headers, payload });
    expect(deletedReplay.statusCode).toBe(404);
  });
});
