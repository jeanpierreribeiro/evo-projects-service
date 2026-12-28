import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import prisma from '../src/db/prisma.js';
import { AuthClient } from '../src/auth/auth-client.js';
import { createTestJwt } from './helpers/auth.js';

vi.mock('../src/auth/auth-client.js', () => ({ AuthClient: { validateToken: vi.fn() }, AuthServiceUnavailableError: class extends Error {} }));

describe('GET /me/follow-ups por HTTP e banco', () => {
  const app = buildApp(); let taskId = ''; let actorId = ''; let token = '';
  beforeAll(async () => {
    const ws = await prisma.workspace.findFirst({ where: { slug: 'operacao-principal', members: { some: { status: 'ACTIVE', role: 'ADMIN' } }, projects: { some: { columns: { some: {} } } } }, include: { members: { where: { status: 'ACTIVE', role: 'ADMIN' }, take: 1 }, projects: { where: { isArchived: false, deletedAt: null }, include: { columns: { orderBy: { position: 'asc' }, take: 1 } }, take: 1 } } });
    const member = ws?.members[0], project = ws?.projects[0], column = project?.columns[0];
    if (!ws || !member || !project || !column) throw new Error('Seed operacao-principal ausente.');
    actorId = member.userId;
    const count = await prisma.project.update({ where: { id: project.id }, data: { taskCounter: { increment: 1 } }, select: { taskCounter: true } });
    const task = await prisma.task.create({ data: { workspaceId: ws.id, projectId: project.id, columnId: column.id, taskNumber: count.taskCounter, title: 'Consulta de follow-ups' } }); taskId = task.id;
    token = await createTestJwt({ sub: actorId, email: member.email, name: member.name });
    (AuthClient.validateToken as any).mockResolvedValue({ valid: true, user: { id: actorId, email: member.email, name: member.name } });
    await app.ready();
    await prisma.taskFollowUp.createMany({ data: [
      { workspaceId: ws.id, taskId, originColumnId: column.id, originColumnName: column.name, title: 'Alfa', dueAt: new Date('2026-12-26T12:00:00Z'), assigneeId: actorId, assigneeName: member.name, createdById: actorId, createdByName: member.name },
      { workspaceId: ws.id, taskId, originColumnId: column.id, originColumnName: column.name, title: 'Beta', dueAt: new Date('2026-12-27T12:00:00Z'), assigneeId: actorId, assigneeName: member.name, createdById: actorId, createdByName: member.name },
    ] });
  });
  afterAll(async () => { await app.close(); if (taskId) await prisma.task.delete({ where: { id: taskId } }).catch(() => undefined); });
  it('filtra e pagina a lista do responsável usando os registros persistidos', async () => {
    const headers = { authorization: `Bearer ${token}` };
    const first = await app.inject({ method: 'GET', url: '/api/v1/projects/me/follow-ups?limit=1', headers });
    expect(first.statusCode).toBe(200); expect(first.json().data).toHaveLength(1); expect(first.json().pagination.hasMore).toBe(true);
    const second = await app.inject({ method: 'GET', url: `/api/v1/projects/me/follow-ups?limit=1&cursor=${first.json().pagination.cursor}`, headers });
    expect(second.statusCode).toBe(200); expect(second.json().data).toHaveLength(1); expect(second.json().pagination.hasMore).toBe(false);
    const filtered = await app.inject({ method: 'GET', url: '/api/v1/projects/me/follow-ups?q=Alfa', headers });
    expect(filtered.json().data.map((row: any) => row.title)).toEqual(['Alfa']);
    const task = await prisma.task.findUniqueOrThrow({ where: { id: taskId }, select: { taskNumber: true, project: { select: { key: true } } } });
    expect(first.json().data[0].task.displayCode).toBe(`${task.project.key || 'PROJ'}-${task.taskNumber}`);
  });
});
