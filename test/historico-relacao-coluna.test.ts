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
const member = { id: `pj38s-${RUN}-admin`, email: `pj38s-${RUN}@teste.local`, name: 'Admin PJ38S' };
let workspaceId: string;
let projectId: string;
let sourceColumnId: string;
let targetColumnId: string;
let app: ReturnType<typeof buildApp>;
let headers: { authorization: string };

async function createTask(title: string) {
  return prisma.task.create({ data: {
    taskNumber: Math.floor(Math.random() * 1_000_000), workspaceId, projectId, columnId: sourceColumnId,
    title, position: 0,
  } });
}

describe('histórico de relação e mudança de coluna', () => {
  beforeAll(async () => {
    const workspace = await prisma.workspace.create({ data: { name: `PJ38S ${RUN}`, slug: `pj38s-${RUN}` } });
    workspaceId = workspace.id;
    await prisma.workspaceMember.create({ data: {
      workspaceId, userId: member.id, email: member.email, name: member.name, role: 'ADMIN', status: 'ACTIVE',
    } });
    const project = await prisma.project.create({ data: {
      workspaceId, name: `Projeto PJ38S ${RUN}`, slug: `pj38s-${RUN}`, key: `P${RUN.slice(-5).toUpperCase()}`,
    } });
    projectId = project.id;
    const source = await prisma.column.create({ data: { projectId, name: 'A fazer', position: 0 } });
    const target = await prisma.column.create({ data: { projectId, name: 'Em andamento', position: 1 } });
    sourceColumnId = source.id;
    targetColumnId = target.id;
    app = buildApp();
    await app.ready();
    const token = await createTestJwt({ sub: member.id, email: member.email, name: member.name });
    headers = { authorization: `Bearer ${token}` };
    (AuthClient.validateToken as any).mockResolvedValue({ valid: true, user: { ...member, role: 'ADMIN' } });
  });

  afterAll(async () => {
    await app?.close();
    await prisma.activity.deleteMany({ where: { workspaceId } });
    await prisma.taskRelation.deleteMany({ where: { task: { workspaceId } } });
    await prisma.task.deleteMany({ where: { workspaceId } });
    await prisma.column.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { workspaceId } });
    await prisma.workspaceMember.deleteMany({ where: { workspaceId } });
    await prisma.workspace.delete({ where: { id: workspaceId } });
  });

  it.each([
    { type: 'BLOCKED_BY', otherType: 'BLOCKS' },
    { type: 'RELATES_TO', otherType: 'RELATES_TO' },
  ])('registra $type nas duas perspectivas ao criar e remover', async ({ type, otherType }) => {
    const task = await createTask('Origem');
    const other = await createTask('Relacionada');
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const created = await app.inject({ method: 'POST', url: `/api/v1/projects/tasks/${task.id}/relations`, headers,
      payload: { relatedTaskId: other.id, type } });
    expect(created.statusCode).toBe(201);
    const relationId = created.json().data.id;

    for (const [current, counterpart, perspective] of [[task, other, type], [other, task, otherType]] as const) {
      const events = await prisma.activity.findMany({ where: { taskId: current.id, action: 'created_relation' } });
      expect(events).toHaveLength(1);
      expect(events[0].details).toMatchObject({ type: perspective, targetTaskId: counterpart.id,
        targetTaskNumber: counterpart.taskNumber, otherTaskId: counterpart.id, otherTaskTitle: counterpart.title,
        otherTaskKey: `${project.key}-${counterpart.taskNumber}` });
    }

    const deleted = await app.inject({ method: 'DELETE', url: `/api/v1/projects/relations/${relationId}`, headers });
    expect(deleted.statusCode).toBe(200);
    for (const [current, counterpart, perspective] of [[task, other, type], [other, task, otherType]] as const) {
      const events = await prisma.activity.findMany({ where: { taskId: current.id, action: 'relation.deleted' } });
      expect(events).toHaveLength(1);
      expect(events[0].details).toMatchObject({ relationId, type: perspective, otherTaskId: counterpart.id,
        otherTaskTitle: counterpart.title, otherTaskKey: `${project.key}-${counterpart.taskNumber}` });
    }
  });

  it('grava os nomes das colunas no movimento pela rota de mover', async () => {
    const task = await createTask('Mover');
    const response = await app.inject({ method: 'PUT', url: `/api/v1/projects/tasks/${task.id}/move`, headers,
      payload: { targetColumnId, targetPosition: 0 } });
    expect(response.statusCode).toBe(200);
    const event = await prisma.activity.findFirstOrThrow({ where: { taskId: task.id, action: 'moved_task' } });
    expect(event.details).toMatchObject({ sourceColumnName: 'A fazer', targetColumnName: 'Em andamento' });
  });

  it('PUT só com columnId grava moved_task sem updated_task', async () => {
    const task = await createTask('Só coluna');
    const response = await app.inject({ method: 'PUT', url: `/api/v1/projects/tasks/${task.id}`, headers, payload: { columnId: targetColumnId } });
    expect(response.statusCode).toBe(200);
    const events = await prisma.activity.findMany({ where: { taskId: task.id } });
    expect(events.map((event) => event.action)).toEqual(['moved_task']);
    expect(events[0].details).toMatchObject({ sourceColumnName: 'A fazer', targetColumnName: 'Em andamento' });
  });

  it('PUT com columnId e title grava moved_task e updated_task', async () => {
    const task = await createTask('Título antigo');
    const response = await app.inject({ method: 'PUT', url: `/api/v1/projects/tasks/${task.id}`, headers,
      payload: { columnId: targetColumnId, title: 'Título novo' } });
    expect(response.statusCode).toBe(200);
    const events = await prisma.activity.findMany({ where: { taskId: task.id } });
    expect(events.map((event) => event.action).sort()).toEqual(['moved_task', 'updated_task']);
    expect((events.find((event) => event.action === 'updated_task')?.details as any).changes.map((change: any) => change.field)).toEqual(['title']);
  });
});
