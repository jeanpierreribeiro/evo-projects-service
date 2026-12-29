import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import prisma from '../src/db/prisma.js';
import { AuthClient } from '../src/auth/auth-client.js';
import { createTestJwt } from './helpers/auth.js';

vi.mock('../src/auth/auth-client.js', () => ({
  AuthClient: { validateToken: vi.fn() },
  AuthServiceUnavailableError: class AuthServiceUnavailableError extends Error {},
}));

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const admin = { id: `pj33s-${RUN}-admin`, email: `pj33s-${RUN}-admin@teste.local`, name: 'Admin PJ33S' };
const viewer = { id: `pj33s-${RUN}-viewer`, email: `pj33s-${RUN}-viewer@teste.local`, name: 'Viewer PJ33S' };
const outsider = { id: `pj33s-${RUN}-outsider`, email: `pj33s-${RUN}-outsider@teste.local`, name: 'Fora PJ33S' };
let workspaceId: string;
let taskId: string;
let app: ReturnType<typeof buildApp>;
let tokens: Record<string, string>;

describe('GET /tasks/:taskId/activities', () => {
  beforeAll(async () => {
    const workspace = await prisma.workspace.create({ data: { name: `PJ33S ${RUN}`, slug: `pj33s-${RUN}` } });
    workspaceId = workspace.id;
    for (const [person, role] of [[admin, 'ADMIN'], [viewer, 'VIEWER']] as const) {
      await prisma.workspaceMember.create({ data: { workspaceId, userId: person.id, email: person.email, name: person.name, role, status: 'ACTIVE' } });
    }
    const project = await prisma.project.create({ data: { workspaceId, name: `Projeto ${RUN}`, slug: `projeto-${RUN}`, key: `J${RUN.slice(-5).toUpperCase()}` } });
    const column = await prisma.column.create({ data: { projectId: project.id, name: 'A fazer', position: 0 } });
    const task = await prisma.task.create({ data: { workspaceId, projectId: project.id, columnId: column.id, title: 'Tarefa histórica', taskNumber: Math.floor(Math.random() * 1000000) + 1, position: 0 } });
    taskId = task.id;
    const otherTask = await prisma.task.create({ data: { workspaceId, projectId: project.id, columnId: column.id, title: 'Outra tarefa', taskNumber: Math.floor(Math.random() * 1000000) + 1, position: 1 } });
    await prisma.activity.createMany({ data: [
      { workspaceId, projectId: project.id, taskId, userId: admin.id, userName: admin.name, action: 'updated_task', details: { changes: [{ field: 'title' }] }, createdAt: new Date('2026-12-10T10:00:00Z') },
      { workspaceId, projectId: project.id, taskId, userId: viewer.id, userName: viewer.name, action: 'subtask.created', details: { title: 'Item' }, createdAt: new Date('2026-12-11T10:00:00Z') },
      { workspaceId, projectId: project.id, taskId: otherTask.id, userId: admin.id, userName: admin.name, action: 'updated_task', details: { other: true } },
    ] });
    tokens = Object.fromEntries(await Promise.all([admin, viewer, outsider].map(async (person) => [person.id, await createTestJwt({ sub: person.id, email: person.email, name: person.name })])));
    (AuthClient.validateToken as any).mockImplementation(async (token: string) => {
      const person = [admin, viewer, outsider].find((candidate) => tokens[candidate.id] === token);
      return { valid: true, user: person ? { ...person, role: 'ADMIN' } : null };
    });
    app = buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await prisma.activity.deleteMany({ where: { workspaceId } });
    await prisma.task.deleteMany({ where: { workspaceId } });
    await prisma.project.deleteMany({ where: { workspaceId } });
    await prisma.workspaceMember.deleteMany({ where: { workspaceId } });
    await prisma.workspace.delete({ where: { id: workspaceId } });
  });

  it('filtra pela tarefa, mantém ordem e detalhes e pagina por cursor', async () => {
    const headers = { authorization: `Bearer ${tokens[admin.id]}` };
    const first = await app.inject({ method: 'GET', url: `/api/v1/projects/tasks/${taskId}/activities?limit=1`, headers });
    expect(first.statusCode).toBe(200);
    expect(first.json().data).toHaveLength(1);
    expect(first.json().data[0].action).toBe('subtask.created');
    expect(first.json().data[0].details).toEqual({ title: 'Item' });
    expect(first.json().pagination).toMatchObject({ hasMore: true, limit: 1 });
    const next = await app.inject({ method: 'GET', url: `/api/v1/projects/tasks/${taskId}/activities?limit=1&cursor=${first.json().pagination.cursor}`, headers });
    expect(next.json().data).toHaveLength(1);
    expect(next.json().data[0].action).toBe('updated_task');
    expect(next.json().pagination.hasMore).toBe(false);
  });

  it('permite leitura ao VIEWER e nega usuário de fora do workspace', async () => {
    const viewerResponse = await app.inject({ method: 'GET', url: `/api/v1/projects/tasks/${taskId}/activities`, headers: { authorization: `Bearer ${tokens[viewer.id]}` } });
    expect(viewerResponse.statusCode).toBe(200);
    const outsiderResponse = await app.inject({ method: 'GET', url: `/api/v1/projects/tasks/${taskId}/activities`, headers: { authorization: `Bearer ${tokens[outsider.id]}` } });
    expect([403, 404]).toContain(outsiderResponse.statusCode);
  });
});
