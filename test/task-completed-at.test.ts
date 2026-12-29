import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import prisma from '../src/db/prisma.js';
import { TaskService } from '../src/services/task.service.js';
import { AuthClient } from '../src/auth/auth-client.js';
import { createTestJwt } from './helpers/auth.js';
import { toTaskCustomerAgentDTO } from '../src/dto/task-dto.js';

vi.mock('../src/auth/auth-client.js', () => ({
  AuthClient: { validateToken: vi.fn() },
  AuthServiceUnavailableError: class AuthServiceUnavailableError extends Error {},
}));

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const actor = { type: 'user' as const, id: `pj20-${RUN}-admin`, email: `pj20-${RUN}@teste.local`, name: 'Admin PJ20' };
let workspaceId: string;
let projectId: string;
let todoId: string;
let doneId: string;
let done2Id: string;
let app: ReturnType<typeof buildApp> = buildApp();
let token: string;

async function createTask(title: string, columnId = todoId) {
  return prisma.task.create({ data: {
    taskNumber: Math.floor(Math.random() * 1000000) + 1, workspaceId, projectId, columnId,
    title, position: 0,
  } });
}

describe('completedAt', () => {
  it('inclui a data no DTO usado pelo MCP de atendimento', () => {
    const completedAt = new Date('2026-12-11T12:00:00.000Z');
    expect(toTaskCustomerAgentDTO({ id: 'task', taskNumber: 1, title: 'Tarefa', completedAt })?.completedAt)
      .toBe(completedAt.toISOString());
    expect(toTaskCustomerAgentDTO({ id: 'task', taskNumber: 1, title: 'Tarefa', completedAt: null })?.completedAt)
      .toBeNull();
  });
  beforeAll(async () => {
    const workspace = await prisma.workspace.create({ data: { name: `PJ20 ${RUN}`, slug: `pj20-${RUN}` } });
    workspaceId = workspace.id;
    await prisma.workspaceMember.create({ data: {
      workspaceId, userId: actor.id, email: actor.email, name: actor.name, role: 'ADMIN', status: 'ACTIVE',
    } });
    const project = await prisma.project.create({ data: {
      workspaceId, name: `Projeto PJ20 ${RUN}`, slug: `pj20-${RUN}`, key: `J${RUN.slice(-5).toUpperCase()}`,
    } });
    projectId = project.id;
    const todo = await prisma.column.create({ data: { projectId, name: 'A fazer', position: 0 } });
    const done = await prisma.column.create({ data: { projectId, name: 'Concluído', position: 1, isDoneColumn: true } });
    const done2 = await prisma.column.create({ data: { projectId, name: 'Feito', position: 2, isDoneColumn: true } });
    todoId = todo.id; doneId = done.id; done2Id = done2.id;
    app = buildApp(); await app.ready();
    token = await createTestJwt({ sub: actor.id, email: actor.email, name: actor.name });
    (AuthClient.validateToken as any).mockResolvedValue({ valid: true, user: { ...actor, role: 'ADMIN' } });
  });

  afterAll(async () => {
    await app.close();
    await prisma.activity.deleteMany({ where: { workspaceId } });
    await prisma.task.deleteMany({ where: { workspaceId } });
    await prisma.project.deleteMany({ where: { workspaceId } });
    await prisma.workspaceMember.deleteMany({ where: { workspaceId } });
    await prisma.workspace.delete({ where: { id: workspaceId } });
  });

  it('marca criação direta e entrada em conclusão, limpa ao reabrir e mantém entre conclusões', async () => {
    const createdDone = await TaskService.createTask(projectId, { title: 'Criada concluída', columnId: doneId }, actor);
    expect(createdDone.completedAt).toBeTruthy();
    const task = await TaskService.createTask(projectId, { title: 'Movida' }, actor);
    expect(task.completedAt).toBeNull();
    const completed = await TaskService.moveTask(task.id, doneId, 0, actor);
    expect(completed.completedAt).toBeTruthy();
    const stamp = completed.completedAt;
    const betweenDone = await TaskService.moveTask(task.id, done2Id, 0, actor);
    expect(betweenDone.completedAt).toBe(stamp);
    const reopened = await TaskService.moveTask(task.id, todoId, 0, actor);
    expect(reopened.completedAt).toBeNull();
    const api = await app.inject({ method: 'GET', url: `/api/v1/projects/tasks/${createdDone.id}`, headers: { authorization: `Bearer ${token}` } });
    expect(api.statusCode).toBe(200);
    expect(api.json().data.completedAt).toBe(createdDone.completedAt);
  });

  it('atualiza completedAt ao mudar natureza da coluna e ao excluir conclusão', async () => {
    const task = await createTask('Troca natureza');
    await prisma.task.update({ where: { id: task.id }, data: { columnId: doneId, completedAt: new Date() } });
    const headers = { authorization: `Bearer ${token}` };
    const desmarcada = await app.inject({ method: 'PATCH', url: `/api/v1/projects/columns/${doneId}`, headers, payload: { isDoneColumn: false } });
    expect(desmarcada.statusCode).toBe(200);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).completedAt).toBeNull();
    const marcada = await app.inject({ method: 'PATCH', url: `/api/v1/projects/columns/${doneId}`, headers, payload: { isDoneColumn: true } });
    expect(marcada.statusCode).toBe(200);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).completedAt).toBeTruthy();
    const apagada = await app.inject({ method: 'DELETE', url: `/api/v1/projects/columns/${doneId}`, headers, payload: { destinationColumnId: todoId } });
    expect(apagada.statusCode).toBe(200);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).completedAt).toBeNull();
  });
});
