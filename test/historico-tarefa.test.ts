import { beforeEach, describe, expect, it } from 'vitest';
import prisma from '../src/db/prisma.js';
import { ProjectService } from '../src/services/project.service.js';
import { TaskService } from '../src/services/task.service.js';
import { UserActor } from '../src/types/auth.js';

describe('histórico da tarefa', () => {
  let workspaceId: string;
  let projectId: string;
  let actor: UserActor;

  beforeEach(async () => {
    const ws = await prisma.workspace.findFirst({
      where: { slug: 'operacao-principal', members: { some: { status: 'ACTIVE', role: 'ADMIN' } } },
      include: { members: { where: { status: 'ACTIVE', role: 'ADMIN' } } },
    });
    if (!ws?.members.length) throw new Error('Ambiente de teste sem workspace ativo.');
    workspaceId = ws.id;
    actor = { type: 'user', id: ws.members[0].userId, email: ws.members[0].email, name: ws.members[0].name,
      role: 'ADMIN', tokenWorkspaceId: ws.id } as UserActor;
    const project = await ProjectService.createProject(workspaceId, {
      name: `Projeto Histórico ${Date.now()}-${Math.random()}`,
      key: `H${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
    }, actor);
    projectId = project.id;
  });

  it('registra somente os campos de tarefa que mudaram e omite evento em edição vazia', async () => {
    const task = await TaskService.createTask(projectId, { title: 'Antes', tags: ['antiga'] }, actor);
    await TaskService.updateTask(task.id, {
      title: 'Depois', description: 'descrição privada', priority: 'HIGH' as any,
      assigneeId: actor.id, dueDate: '2026-12-20', estimatedMinutes: 90, tags: ['nova'],
    }, actor);
    let events = await prisma.activity.findMany({ where: { taskId: task.id, action: 'updated_task' }, orderBy: { createdAt: 'desc' } });
    expect(events).toHaveLength(1);
    expect(events[0].userName).toBe(actor.name);
    const details = events[0].details as any;
    expect(details.changes.map((change: any) => change.field)).toEqual(['title', 'description', 'priority', 'assignee', 'dueDate', 'estimate', 'tags']);
    expect(JSON.stringify(details)).not.toContain('descrição privada');
    await TaskService.updateTask(task.id, {}, actor);
    events = await prisma.activity.findMany({ where: { taskId: task.id, action: 'updated_task' } });
    expect(events).toHaveLength(1);
  });

  it('registra eventos de checklist, remoção de dependência e exclusão de comentário', async () => {
    const task = await TaskService.createTask(projectId, { title: 'Principal' }, actor);
    const other = await TaskService.createTask(projectId, { title: 'Dependência' }, actor);
    const subtask = await TaskService.addSubtask(task.id, 'Item', actor);
    await TaskService.updateSubtask(subtask.id, { title: 'Renomeado' }, actor);
    await TaskService.updateSubtask(subtask.id, { completed: true }, actor);
    await TaskService.updateSubtask(subtask.id, { completed: false }, actor);
    await TaskService.deleteSubtask(subtask.id, actor);
    const relation = await TaskService.addRelation(task.id, other.id, 'BLOCKS', actor);
    await TaskService.removeRelation(relation.id, actor);
    const comment = await TaskService.addComment(task.id, 'texto privado', actor);
    await TaskService.deleteComment(comment.id, actor);

    const events = await prisma.activity.findMany({ where: { taskId: task.id }, orderBy: { createdAt: 'asc' } });
    const actions = events.map((event) => event.action);
    expect(actions).toEqual(expect.arrayContaining([
      'subtask.created', 'subtask.updated', 'subtask.completed', 'subtask.reopened', 'subtask.deleted', 'relation.deleted', 'comment.deleted',
    ]));
    const deletedComment = events.find((event) => event.action === 'comment.deleted')!;
    const deletedSubtask = events.find((event) => event.action === 'subtask.deleted')!;
    expect(deletedSubtask.projectId).toBe(projectId);
    expect(deletedSubtask.userName).toBe(actor.name);
    expect(deletedComment.details).toEqual({ commentId: comment.id });
    expect(JSON.stringify(events.map((event) => event.details))).not.toContain('texto privado');
  });

  it('registra renomeação e conclusão simultâneas do checklist', async () => {
    const task = await TaskService.createTask(projectId, { title: 'Principal' }, actor);
    const subtask = await TaskService.addSubtask(task.id, 'Antes', actor);
    await TaskService.updateSubtask(subtask.id, { title: 'Depois', completed: true }, actor);
    const events = await prisma.activity.findMany({ where: { taskId: task.id, action: { in: ['subtask.updated', 'subtask.completed'] } } });
    expect(events).toHaveLength(2);
    expect(events.find((event) => event.action === 'subtask.updated')?.details).toEqual({ subtaskId: subtask.id, title: 'Depois', previousTitle: 'Antes' });
    expect(events.find((event) => event.action === 'subtask.completed')?.details).toEqual({ subtaskId: subtask.id, title: 'Depois' });
  });
});
