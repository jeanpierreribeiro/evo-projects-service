import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import prisma from '../src/db/prisma.js';
import { AuthClient } from '../src/auth/auth-client.js';
import { createTestJwt } from './helpers/auth.js';

vi.mock('../src/auth/auth-client.js', () => ({ AuthClient: { validateToken: vi.fn() }, AuthServiceUnavailableError: class extends Error {} }));

describe('compatibilidade HTTP real do cliente atual de comentários', () => {
  const app = buildApp();
  let taskId = '';
  let workspaceId = '';
  let actorId = '';
  let token = '';
  beforeAll(async () => {
    const ws = await prisma.workspace.findFirst({ where: { slug: 'operacao-principal', members: { some: { status: 'ACTIVE', role: 'ADMIN' } }, projects: { some: { columns: { some: {} } } } }, include: { members: { where: { status: 'ACTIVE', role: 'ADMIN' }, take: 1 }, projects: { where: { isArchived: false, deletedAt: null }, include: { columns: { orderBy: { position: 'asc' }, take: 1 } }, take: 1 } } });
    const member = ws?.members[0], project = ws?.projects[0], column = project?.columns[0];
    if (!ws || !member || !project || !column) throw new Error('Seed operacao-principal ausente.');
    workspaceId = ws.id; actorId = member.userId;
    const counter = await prisma.project.update({ where: { id: project.id }, data: { taskCounter: { increment: 1 } }, select: { taskCounter: true } });
    const task = await prisma.task.create({ data: { workspaceId, projectId: project.id, columnId: column.id, taskNumber: counter.taskCounter, title: 'Contrato legado comentários' } });
    taskId = task.id;
    token = await createTestJwt({ sub: actorId, email: member.email, name: member.name });
    (AuthClient.validateToken as any).mockResolvedValue({ valid: true, user: { id: actorId, email: member.email, name: member.name } });
    await app.ready();
  });
  afterAll(async () => { await app.close(); if (taskId) await prisma.task.delete({ where: { id: taskId } }).catch(() => undefined); });

  it('aceita POST/PATCH legados e retorna comentários reais com anexo e apontamento', async () => {
    const headers = { authorization: `Bearer ${token}` };
    const created = await app.inject({ method: 'POST', url: `/api/v1/projects/tasks/${taskId}/comments`, headers, payload: { content: 'nota simples', mentionUserIds: [] } });
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id;
    const attachment = await prisma.attachment.create({ data: { workspaceId, taskId, commentId: id, isInternal: true, storageKey: `test/${taskId}-legacy.txt`, filename: 'legacy.txt', mimeType: 'text/plain', sizeBytes: 1, hashSha256: '0'.repeat(64), uploadedById: actorId } });
    await prisma.timeEntry.create({ data: { taskId, userId: actorId, userName: 'Pessoa', description: 'tempo legado', durationMinutes: 15 } });
    const patched = await app.inject({ method: 'PATCH', url: `/api/v1/projects/comments/${id}`, headers, payload: { content: 'nota editada', mentionUserIds: [] } });
    const listed = await app.inject({ method: 'GET', url: `/api/v1/projects/tasks/${taskId}/comments`, headers });
    const time = await app.inject({ method: 'GET', url: `/api/v1/projects/tasks/${taskId}/time-entries`, headers });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().data.content).toBe('nota editada');
    expect(listed.json().data[0].attachments.map((item: any) => item.id)).toContain(attachment.id);
    expect(time.json().data.entries[0].description).toBe('tempo legado');
  });
});
