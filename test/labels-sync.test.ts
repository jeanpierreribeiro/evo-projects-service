import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import prisma from '../src/db/prisma.js';
import { TaskService } from '../src/services/task.service.js';
import { ProjectService } from '../src/services/project.service.js';
import { AuthClient } from '../src/auth/auth-client.js';
import { createTestJwt } from './helpers/auth.js';

vi.mock('../src/auth/auth-client.js', () => ({
  AuthClient: { validateToken: vi.fn() },
  AuthServiceUnavailableError: class AuthServiceUnavailableError extends Error {},
}));

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const admin = { id: `pj35-${RUN}-admin`, email: `pj35-${RUN}-admin@test.local`, name: 'Admin PJ35' };
const member = { id: `pj35-${RUN}-member`, email: `pj35-${RUN}-member@test.local`, name: 'Member PJ35' };
let workspaceId: string;
let projectId: string;
let app = buildApp();
const headers = (token: string) => ({ authorization: `Bearer ${token}` });
let adminHeaders: ReturnType<typeof headers>;
let memberHeaders: ReturnType<typeof headers>;

describe('sincronização de etiquetas ao renomear e excluir', () => {
  beforeAll(async () => {
    const workspace = await prisma.workspace.create({ data: { name: `PJ35 ${RUN}`, slug: `pj35-${RUN}` } });
    workspaceId = workspace.id;
    await prisma.workspaceMember.createMany({ data: [
      { workspaceId, userId: admin.id, email: admin.email, name: admin.name, role: 'ADMIN', status: 'ACTIVE' },
      { workspaceId, userId: member.id, email: member.email, name: member.name, role: 'MEMBER', status: 'ACTIVE' },
    ] });
    const project = await ProjectService.createProject(workspaceId, { name: `Projeto PJ35 ${RUN}`, key: `P${RUN.slice(-5).toUpperCase()}` }, { type: 'user', ...admin });
    projectId = project.id;
    app = buildApp(); await app.ready();
    const adminToken = await createTestJwt({ sub: admin.id, email: admin.email, name: admin.name });
    const memberToken = await createTestJwt({ sub: member.id, email: member.email, name: member.name });
    adminHeaders = headers(adminToken); memberHeaders = headers(memberToken);
    (AuthClient.validateToken as any).mockImplementation(async (token: string) => {
      const user = token === adminToken ? admin : member;
      return { valid: true, user: { ...user, role: token === adminToken ? 'ADMIN' : 'MEMBER' } };
    });
  });

  afterAll(async () => {
    await app.close();
    await prisma.activity.deleteMany({ where: { workspaceId } });
    await prisma.task.deleteMany({ where: { workspaceId } });
    await prisma.label.deleteMany({ where: { workspaceId } });
    await prisma.project.deleteMany({ where: { workspaceId } });
    await prisma.workspaceMember.deleteMany({ where: { workspaceId } });
    await prisma.workspace.delete({ where: { id: workspaceId } });
  });

  it('renomeia tarefas atomicamente, evita duplicata, preserva TaskLabel e registra auditoria', async () => {
    const create = await app.inject({ method: 'POST', url: `/api/v1/projects/workspaces/${workspaceId}/labels`, headers: adminHeaders, payload: { name: 'Urgente' } });
    expect(create.statusCode).toBe(201);
    const labelId = create.json().data.id;
    const first = await TaskService.createTask(projectId, { title: 'Primeira', tags: ['Urgente', 'Backend'] }, { type: 'user', ...admin });
    const second = await TaskService.createTask(projectId, { title: 'Segunda', tags: ['Urgente'] }, { type: 'user', ...admin });
    await TaskService.createTask(projectId, { title: 'Terceira', tags: ['Bloqueio'] }, { type: 'user', ...admin });
    const clash = await app.inject({ method: 'PATCH', url: `/api/v1/projects/labels/${labelId}`, headers: adminHeaders, payload: { name: 'bloqueio' } });
    expect(clash.statusCode).toBe(409);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: first.id } })).tags).toEqual(['Urgente', 'Backend']);
    const beforeVersion = first.version;
    const renamed = await app.inject({ method: 'PATCH', url: `/api/v1/projects/labels/${labelId}`, headers: adminHeaders, payload: { name: 'Crítico' } });
    expect(renamed.statusCode).toBe(200);
    const firstAfter = await prisma.task.findUniqueOrThrow({ where: { id: first.id }, include: { labels: { include: { label: true } } } });
    const secondAfter = await prisma.task.findUniqueOrThrow({ where: { id: second.id } });
    expect(firstAfter.tags).toEqual(['Backend', 'Crítico']);
    expect(firstAfter.version).toBe(beforeVersion + 1);
    expect(firstAfter.labels.map((link) => link.label.id)).toContain(labelId);
    expect(secondAfter.tags).toEqual(['Crítico']);
    const event = await prisma.activity.findFirst({ where: { taskId: first.id, action: 'updated_task' }, orderBy: { createdAt: 'desc' } });
    expect((event?.details as any).changes).toEqual([{ field: 'tags', added: ['Crítico'], removed: ['Urgente'] }]);
    const colorOnly = await app.inject({ method: 'PATCH', url: `/api/v1/projects/labels/${labelId}`, headers: adminHeaders, payload: { color: '#ef4444' } });
    expect(colorOnly.statusCode).toBe(200);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: first.id } })).version).toBe(firstAfter.version);
  });

  it('remove a etiqueta das tarefas ao excluir e restringe renomear/excluir a ADMIN', async () => {
    const task = await TaskService.createTask(projectId, { title: 'Para excluir', tags: ['Remover'] }, { type: 'user', ...admin });
    const label = await prisma.label.findUniqueOrThrow({ where: { workspaceId_normalizedName: { workspaceId, normalizedName: 'remover' } } });
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/projects/labels/${label.id}`, headers: memberHeaders, payload: { name: 'Outro' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/projects/labels/${label.id}`, headers: memberHeaders })).statusCode).toBe(403);
    const deleted = await app.inject({ method: 'DELETE', url: `/api/v1/projects/labels/${label.id}`, headers: adminHeaders });
    expect(deleted.statusCode).toBe(200);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).tags).toEqual([]);
    expect(await prisma.label.findUnique({ where: { id: label.id } })).toBeNull();
  });
});
