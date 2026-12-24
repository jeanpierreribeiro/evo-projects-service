import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import prisma from '../src/db/prisma.js';
import { TaskService } from '../src/services/task.service.js';
import { ProjectService } from '../src/services/project.service.js';
import { CustomFieldService } from '../src/services/custom-field.service.js';
import { TransferService } from '../src/services/transfer.service.js';
import { AuthClient } from '../src/auth/auth-client.js';
import { createTestJwt } from './helpers/auth.js';
import { Actor } from '../src/types/auth.js';
import { RelationType, WorkspaceRole } from '@prisma/client';
import { ValidationError } from '../src/errors/app-error.js';

vi.mock('../src/auth/auth-client.js', () => ({
  AuthClient: { validateToken: vi.fn() },
  AuthServiceUnavailableError: class AuthServiceUnavailableError extends Error {},
}));

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

interface TestUser {
  id: string;
  email: string;
  name: string;
}

const adminA: TestUser = {
  id: `g5-${RUN}-admin-a`,
  email: `g5-${RUN}-admin-a@test.local`,
  name: 'Admin A G5',
};
const memberA: TestUser = {
  id: `g5-${RUN}-member-a`,
  email: `g5-${RUN}-member-a@test.local`,
  name: 'Member A G5',
};
const adminB: TestUser = {
  id: `g5-${RUN}-admin-b`,
  email: `g5-${RUN}-admin-b@test.local`,
  name: 'Admin B G5',
};
const memberB: TestUser = {
  id: `g5-${RUN}-member-b`,
  email: `g5-${RUN}-member-b@test.local`,
  name: 'Member B G5',
};

function actorOf(user: TestUser): Actor {
  return { type: 'user', id: user.id, email: user.email, name: user.name };
}

const adminActor = actorOf(adminA);
const memberActor = actorOf(memberA);

let app = buildApp();
let workspaceAId: string;
let workspaceBId: string;
const createdWorkspaceIds: string[] = [];
const tokens = new Map<string, TestUser & { role: string }>();

function headersFor(user: TestUser) {
  return { authorization: `Bearer ${tokenFor(user)}` };
}

function tokenFor(user: TestUser): string {
  for (const [token, mapped] of tokens.entries()) {
    if (mapped.id === user.id) return token;
  }
  throw new Error(`Token não encontrado para ${user.id}`);
}

async function createProject(workspaceId: string, prefix: string, actor: Actor = adminActor) {
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.toUpperCase();
  return ProjectService.createProject(
    workspaceId,
    { name: `Projeto ${prefix} ${suffix}`, key: `G${prefix}${suffix}`.slice(0, 10) },
    actor
  );
}

async function createTestWorkspace(slugSuffix: string) {
  const workspace = await prisma.workspace.create({
    data: { name: `Workspace G5 ${slugSuffix} ${RUN}`, slug: `g5-${slugSuffix}-${RUN}` },
  });
  createdWorkspaceIds.push(workspace.id);
  return workspace;
}

beforeAll(async () => {
  const wsA = await createTestWorkspace('a');
  workspaceAId = wsA.id;
  await prisma.workspaceMember.createMany({
    data: [
      {
        workspaceId: workspaceAId,
        userId: adminA.id,
        email: adminA.email,
        name: adminA.name,
        role: WorkspaceRole.ADMIN,
        status: 'ACTIVE',
      },
      {
        workspaceId: workspaceAId,
        userId: memberA.id,
        email: memberA.email,
        name: memberA.name,
        role: WorkspaceRole.MEMBER,
        status: 'ACTIVE',
      },
    ],
  });

  const wsB = await createTestWorkspace('b');
  workspaceBId = wsB.id;
  await prisma.workspaceMember.createMany({
    data: [
      {
        workspaceId: workspaceBId,
        userId: adminB.id,
        email: adminB.email,
        name: adminB.name,
        role: WorkspaceRole.ADMIN,
        status: 'ACTIVE',
      },
      {
        workspaceId: workspaceBId,
        userId: memberB.id,
        email: memberB.email,
        name: memberB.name,
        role: WorkspaceRole.MEMBER,
        status: 'ACTIVE',
      },
    ],
  });

  app = buildApp();
  await app.ready();

  for (const [user, role] of [
    [adminA, 'ADMIN'],
    [memberA, 'MEMBER'],
    [adminB, 'ADMIN'],
    [memberB, 'MEMBER'],
  ] as const) {
    const token = await createTestJwt({ sub: user.id, email: user.email, name: user.name });
    tokens.set(token, { ...user, role });
  }

  (AuthClient.validateToken as any).mockImplementation(async (token: string) => {
    const user = tokens.get(token);
    if (!user) return { valid: false };
    return { valid: true, user };
  });
});

afterAll(async () => {
  await app.close();
  if (createdWorkspaceIds.length > 0) {
    await prisma.activity.deleteMany({ where: { workspaceId: { in: createdWorkspaceIds } } });
    await prisma.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds } } });
  }
});

describe('FX-PJ-G5: Tarefas, projetos e campos', () => {
  describe('P1-1: tags equivalentes por caixa não duplicam vínculos', () => {
    it('cria e atualiza tarefa com tags equivalentes mantendo um único vínculo', async () => {
      const project = await createProject(workspaceAId, 'T1');
      const headers = headersFor(adminA);

      const created = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/projects/${project.id}/tasks`,
        headers,
        payload: { title: 'Tarefa tags duplicadas', tags: ['Urgente', ' urgente ', 'URGENTE'] },
      });
      expect(created.statusCode).toBe(201);
      const createdTask = created.json().data;
      expect(createdTask.tags).toHaveLength(1);
      expect(createdTask.labels).toHaveLength(1);
      expect(
        await prisma.taskLabel.count({ where: { taskId: createdTask.id } })
      ).toBe(1);

      const updated = await app.inject({
        method: 'PATCH',
        url: `/api/v1/projects/tasks/${createdTask.id}`,
        headers,
        payload: { tags: ['Beta', ' beta ', 'BETA'] },
      });
      expect(updated.statusCode).toBe(200);
      const updatedTask = updated.json().data;
      expect(updatedTask.tags).toHaveLength(1);
      expect(updatedTask.labels).toHaveLength(1);
      expect(
        await prisma.taskLabel.count({ where: { taskId: createdTask.id } })
      ).toBe(1);
    });
  });

  describe('P1-2: operações por ID de filho respeitam o estado da tarefa', () => {
    it('bloqueia edição/exclusão de filhos quando a tarefa está arquivada e quando foi excluída logicamente', async () => {
      const project = await createProject(workspaceAId, 'T2');
      const task = await TaskService.createTask(project.id, { title: 'Tarefa pai' }, adminActor);

      const comment = await TaskService.addComment(task.id, 'Comentário original', memberActor);
      const subtask = await TaskService.addSubtask(task.id, 'Subtarefa original', memberActor);
      const resource = await TaskService.addResource(
        task.id,
        { title: 'Recurso', url: 'https://example.com/recurso' },
        memberActor
      );
      const timeEntry = await TaskService.addTimeEntry(
        task.id,
        { durationMinutes: 30, description: 'Tempo original' },
        memberActor
      );
      const otherTaskSameProject = await TaskService.createTask(
        project.id,
        { title: 'Tarefa relacionada' },
        adminActor
      );
      const relation = await TaskService.addRelation(
        task.id,
        otherTaskSameProject.id,
        RelationType.RELATES_TO,
        adminActor
      );

      const memberHeaders = headersFor(memberA);
      const adminHeaders = headersFor(adminA);

      // Arquiva a tarefa pai
      const archived = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/tasks/${task.id}/archive`,
        headers: adminHeaders,
      });
      expect(archived.statusCode).toBe(200);

      const archivedAttempts = [
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/projects/comments/${comment.id}`,
          headers: memberHeaders,
          payload: { content: 'Alteração indevida' },
        }),
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/projects/subtasks/${subtask.id}`,
          headers: memberHeaders,
        }),
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/projects/resources/${resource.id}`,
          headers: memberHeaders,
        }),
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/projects/time-entries/${timeEntry.id}`,
          headers: memberHeaders,
          payload: { durationMinutes: 60 },
        }),
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/projects/time-entries/${timeEntry.id}`,
          headers: memberHeaders,
        }),
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/projects/relations/${relation.id}`,
          headers: memberHeaders,
        }),
      ];
      for (const response of archivedAttempts) {
        expect(response.statusCode).toBe(403);
      }

      expect((await prisma.comment.findUniqueOrThrow({ where: { id: comment.id } })).content).toBe(
        'Comentário original'
      );
      expect(await prisma.subtask.findUnique({ where: { id: subtask.id } })).not.toBeNull();
      expect(await prisma.taskResource.findUnique({ where: { id: resource.id } })).not.toBeNull();
      expect(
        (await prisma.timeEntry.findUniqueOrThrow({ where: { id: timeEntry.id } })).durationMinutes
      ).toBe(30);
      expect(await prisma.taskRelation.findUnique({ where: { id: relation.id } })).not.toBeNull();

      // Restaura e exclui logicamente a tarefa pai
      const restored = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/tasks/${task.id}/restore`,
        headers: adminHeaders,
      });
      expect(restored.statusCode).toBe(200);
      const deleted = await app.inject({
        method: 'DELETE',
        url: `/api/v1/projects/tasks/${task.id}`,
        headers: adminHeaders,
      });
      expect(deleted.statusCode).toBe(200);

      const deletedAttempts = [
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/projects/comments/${comment.id}`,
          headers: memberHeaders,
          payload: { content: 'Alteração após exclusão' },
        }),
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/projects/subtasks/${subtask.id}`,
          headers: memberHeaders,
        }),
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/projects/resources/${resource.id}`,
          headers: memberHeaders,
        }),
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/projects/time-entries/${timeEntry.id}`,
          headers: memberHeaders,
          payload: { durationMinutes: 90 },
        }),
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/projects/time-entries/${timeEntry.id}`,
          headers: memberHeaders,
        }),
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/projects/relations/${relation.id}`,
          headers: memberHeaders,
        }),
      ];
      for (const response of deletedAttempts) {
        expect(response.statusCode).toBe(404);
      }

      expect((await prisma.comment.findUniqueOrThrow({ where: { id: comment.id } })).content).toBe(
        'Comentário original'
      );
      expect(await prisma.subtask.findUnique({ where: { id: subtask.id } })).not.toBeNull();
      expect(await prisma.taskResource.findUnique({ where: { id: resource.id } })).not.toBeNull();
      expect(
        (await prisma.timeEntry.findUniqueOrThrow({ where: { id: timeEntry.id } })).durationMinutes
      ).toBe(30);
      expect(await prisma.taskRelation.findUnique({ where: { id: relation.id } })).not.toBeNull();

      // Ator de outro workspace não alcança os filhos (404)
      const outsiderComment = await app.inject({
        method: 'PATCH',
        url: `/api/v1/projects/comments/${comment.id}`,
        headers: headersFor(adminB),
        payload: { content: 'Intrusão' },
      });
      expect(outsiderComment.statusCode).toBe(404);
      const outsiderSubtask = await app.inject({
        method: 'DELETE',
        url: `/api/v1/projects/subtasks/${subtask.id}`,
        headers: headersFor(adminB),
      });
      expect(outsiderSubtask.statusCode).toBe(404);
    });

    it('bloqueia filhos quando o projeto ou o workspace pai está arquivado', async () => {
      // Projeto arquivado
      const project = await createProject(workspaceAId, 'T2P');
      const task = await TaskService.createTask(project.id, { title: 'Tarefa projeto arquivado' }, adminActor);
      const comment = await TaskService.addComment(task.id, 'Comentário projeto', memberActor);
      const subtask = await TaskService.addSubtask(task.id, 'Subtarefa projeto', memberActor);

      const archivedProject = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/projects/${project.id}/archive`,
        headers: headersFor(adminA),
      });
      expect(archivedProject.statusCode).toBe(200);

      expect(
        (
          await app.inject({
            method: 'PATCH',
            url: `/api/v1/projects/comments/${comment.id}`,
            headers: headersFor(memberA),
            payload: { content: 'Editar com projeto arquivado' },
          })
        ).statusCode
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'DELETE',
            url: `/api/v1/projects/subtasks/${subtask.id}`,
            headers: headersFor(memberA),
          })
        ).statusCode
      ).toBe(403);

      // Workspace arquivado
      const archivedWs = await createTestWorkspace('arq');
      const wsMember: TestUser = {
        id: `g5-${RUN}-ws-member`,
        email: `g5-${RUN}-ws-member@test.local`,
        name: 'Member WS Arq',
      };
      await prisma.workspaceMember.create({
        data: {
          workspaceId: archivedWs.id,
          userId: wsMember.id,
          email: wsMember.email,
          name: wsMember.name,
          role: WorkspaceRole.MEMBER,
          status: 'ACTIVE',
        },
      });
      const wsAdminActor: Actor = { type: 'user', id: adminA.id, email: adminA.email, name: adminA.name };
      await prisma.workspaceMember.create({
        data: {
          workspaceId: archivedWs.id,
          userId: adminA.id,
          email: adminA.email,
          name: adminA.name,
          role: WorkspaceRole.ADMIN,
          status: 'ACTIVE',
        },
      });
      const wsProject = await createProject(archivedWs.id, 'T2W', wsAdminActor);
      const wsTask = await TaskService.createTask(
        wsProject.id,
        { title: 'Tarefa workspace arquivado' },
        wsAdminActor
      );
      const wsComment = await TaskService.addComment(wsTask.id, 'Comentário ws', wsAdminActor);
      await prisma.workspace.update({ where: { id: archivedWs.id }, data: { isArchived: true } });
      const wsActor: Actor = { type: 'user', id: wsMember.id, email: wsMember.email, name: wsMember.name };
      await expect(
        TaskService.updateComment(wsComment.id, 'Editar com ws arquivado', wsActor)
      ).rejects.toMatchObject({ statusCode: 403 });
    });
  });

  describe('P1-3: criação concorrente de subtarefas serializa a posição', () => {
    it('não repete posição em criações concorrentes', async () => {
      const project = await createProject(workspaceAId, 'T3');
      const task = await TaskService.createTask(project.id, { title: 'Tarefa mãe' }, adminActor);
      await TaskService.addSubtask(task.id, 'Subtarefa 0', adminActor);

      const created = await Promise.all(
        Array.from({ length: 4 }, (_, i) =>
          TaskService.addSubtask(task.id, `Subtarefa concorrente ${i}`, adminActor)
        )
      );

      const all = await prisma.subtask.findMany({
        where: { taskId: task.id },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
      });
      expect(all).toHaveLength(5);
      const positions = all.map((s) => s.position);
      expect(new Set(positions).size).toBe(5);
      expect(positions).toEqual([0, 1, 2, 3, 4]);
      expect(created.every((s) => typeof s.position === 'number')).toBe(true);
    });
  });

  describe('P2-2: criação de projeto valida backlogColumnId', () => {
    it('rejeita coluna de backlog de outro projeto e inexistente sem persistir o projeto', async () => {
      const existing = await createProject(workspaceAId, 'T4E');
      const foreignColumnId = existing.columns[0].id;

      const countBefore = await prisma.project.count({ where: { workspaceId: workspaceAId } });
      const withForeign = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/workspaces/${workspaceAId}/projects`,
        headers: headersFor(adminA),
        payload: {
          name: 'Projeto backlog externo',
          key: `FB${RUN.slice(-4)}`.toUpperCase().slice(0, 10),
          backlogColumnId: foreignColumnId,
        },
      });
      expect(withForeign.statusCode).toBe(400);

      const withMissing = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/workspaces/${workspaceAId}/projects`,
        headers: headersFor(adminA),
        payload: {
          name: 'Projeto backlog inexistente',
          key: `FM${RUN.slice(-4)}`.toUpperCase().slice(0, 10),
          backlogColumnId: 'coluna-inexistente-g5',
        },
      });
      expect(withMissing.statusCode).toBe(400);

      await expect(
        ProjectService.createProject(
          workspaceAId,
          { name: 'Projeto backlog direto', backlogColumnId: foreignColumnId },
          adminActor
        )
      ).rejects.toThrow(ValidationError);

      expect(await prisma.project.count({ where: { workspaceId: workspaceAId } })).toBe(countBefore);
    });
  });

  describe('P2-3: posição de coluna só muda pelo protocolo de ordenação', () => {
    it('rejeita position no PATCH individual e valida a ordenação completa no reorder', async () => {
      const project = await createProject(workspaceAId, 'T5');
      const colsBefore = await prisma.column.findMany({
        where: { projectId: project.id },
        orderBy: { position: 'asc' },
      });
      const first = colsBefore[0];
      const second = colsBefore[1];
      const versionBefore = second.orderVersion;
      const adminHeaders = headersFor(adminA);

      const directPatch = await app.inject({
        method: 'PATCH',
        url: `/api/v1/projects/columns/${second.id}`,
        headers: adminHeaders,
        payload: { position: 0 },
      });
      expect(directPatch.statusCode).toBe(400);

      const secondAfterPatch = await prisma.column.findUniqueOrThrow({ where: { id: second.id } });
      expect(secondAfterPatch.position).toBe(second.position);
      expect(secondAfterPatch.orderVersion).toBe(versionBefore);

      const columnsNow = await prisma.column.findMany({
        where: { projectId: project.id },
        orderBy: { position: 'asc' },
      });
      expect(columnsNow.map((c) => c.position)).toEqual(columnsNow.map((_, i) => i));

      // Ordenação parcial ou com posições repetidas não é aceita
      const invalidPartial = await app.inject({
        method: 'PUT',
        url: `/api/v1/projects/projects/${project.id}/columns/reorder`,
        headers: adminHeaders,
        payload: { columns: [{ id: second.id, position: 0 }] },
      });
      expect(invalidPartial.statusCode).toBe(400);

      const invalidDuplicatePositions = await app.inject({
        method: 'PUT',
        url: `/api/v1/projects/projects/${project.id}/columns/reorder`,
        headers: adminHeaders,
        payload: {
          columns: [
            { id: first.id, position: 0 },
            { id: second.id, position: 0 },
          ],
        },
      });
      expect(invalidDuplicatePositions.statusCode).toBe(400);

      // Ordenação completa válida funciona e incrementa orderVersion
      const reordered = await app.inject({
        method: 'PUT',
        url: `/api/v1/projects/projects/${project.id}/columns/reorder`,
        headers: adminHeaders,
        payload: {
          columns: columnsNow.map((c) => ({ id: c.id, position: columnsNow.length - 1 - c.position })),
        },
      });
      expect(reordered.statusCode).toBe(200);
      const afterReorder = await prisma.column.findMany({
        where: { projectId: project.id },
        orderBy: { position: 'asc' },
      });
      expect(afterReorder.map((c) => c.id)).toEqual([...columnsNow].reverse().map((c) => c.id));
      expect(afterReorder.every((c) => c.orderVersion > 1)).toBe(true);
    });
  });

  describe('P2-4 (DP7): transferência descarta e audita campos homônimos incompatíveis', () => {
    it('lista campos incompatíveis na prévia, descarta o valor na execução e registra na auditoria', async () => {
      const source = await createProject(workspaceAId, 'T6S');
      const target = await createProject(workspaceAId, 'T6T');

      const sourceSelect = await CustomFieldService.createCustomField({
        projectId: source.id,
        name: 'Categoria',
        type: 'select',
        options: [{ label: 'Origem A' }],
        actor: adminActor,
      });
      const targetSelect = await CustomFieldService.createCustomField({
        projectId: target.id,
        name: 'Categoria',
        type: 'select',
        options: [{ label: 'Destino B' }],
        actor: adminActor,
      });
      const sourceNotes = await CustomFieldService.createCustomField({
        projectId: source.id,
        name: 'Notas',
        type: 'text',
        actor: adminActor,
      });
      const targetNotes = await CustomFieldService.createCustomField({
        projectId: target.id,
        name: 'Notas',
        type: 'text',
        actor: adminActor,
      });

      const task = await TaskService.createTask(source.id, { title: 'Tarefa transferível' }, adminActor);
      await CustomFieldService.setTaskCustomFieldValue({
        taskId: task.id,
        fieldId: sourceSelect.id,
        value: sourceSelect.options[0].id,
        actor: adminActor,
      });
      await CustomFieldService.setTaskCustomFieldValue({
        taskId: task.id,
        fieldId: sourceNotes.id,
        value: 'valor compatível',
        actor: adminActor,
      });

      const adminHeaders = headersFor(adminA);
      const preview = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/tasks/${task.id}/transfer/preview`,
        headers: adminHeaders,
        payload: { targetProjectId: target.id },
      });
      expect(preview.statusCode).toBe(200);
      const previewData = preview.json().data as any;
      expect(previewData.incompatibleCustomFieldsCount).toBe(1);
      expect(previewData.incompatibleCustomFields).toHaveLength(1);
      expect(previewData.incompatibleCustomFields[0]).toMatchObject({
        fieldName: 'Categoria',
        sourceType: 'select',
        targetType: 'select',
      });

      // Garante que a previsão também pode ser chamada direto no serviço
      const directPreview = (await TransferService.preview(task.id, target.id, adminActor)) as any;
      expect(directPreview.incompatibleCustomFieldsCount).toBe(1);

      const targetColumn = await prisma.column.findFirstOrThrow({
        where: { projectId: target.id },
        orderBy: { position: 'asc' },
      });
      const executed = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/tasks/${task.id}/transfer`,
        headers: adminHeaders,
        payload: { targetProjectId: target.id, targetColumnId: targetColumn.id },
      });
      expect(executed.statusCode).toBe(200);

      const values = await prisma.customFieldValue.findMany({
        where: { taskId: task.id },
        include: { field: true },
      });
      expect(values).toHaveLength(1);
      expect(values[0].fieldId).toBe(targetNotes.id);
      expect(values[0].value).toBe('valor compatível');
      expect(values.some((v) => v.fieldId === targetSelect.id)).toBe(false);
      expect(values.some((v) => v.fieldId === sourceSelect.id)).toBe(false);

      const activity = await prisma.activity.findFirst({
        where: { taskId: task.id, action: 'task.transferred' },
        orderBy: { createdAt: 'desc' },
      });
      expect(activity).not.toBeNull();
      const details = activity?.details as any;
      expect(details.discardedCustomFields).toHaveLength(1);
      expect(details.discardedCustomFields[0]).toMatchObject({
        fieldName: 'Categoria',
        sourceType: 'select',
        targetType: 'select',
      });
    });
  });

  describe('P2-5: atualização em lote de campos personalizados é atômica', () => {
    it('não deixa gravações parciais se um item do lote falhar', async () => {
      const project = await createProject(workspaceAId, 'T7');
      const otherProject = await createProject(workspaceAId, 'T7O');

      const validField = await CustomFieldService.createCustomField({
        projectId: project.id,
        name: 'Campo válido lote',
        type: 'text',
        actor: adminActor,
      });
      const otherField = await CustomFieldService.createCustomField({
        projectId: otherProject.id,
        name: 'Campo outro projeto',
        type: 'text',
        actor: adminActor,
      });
      const secondValidField = await CustomFieldService.createCustomField({
        projectId: project.id,
        name: 'Segundo campo válido',
        type: 'number',
        actor: adminActor,
      });

      const task = await TaskService.createTask(project.id, { title: 'Tarefa lote' }, adminActor);
      const initialVersion = (await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).version;
      const memberHeaders = headersFor(memberA);

      const failed = await app.inject({
        method: 'PUT',
        url: `/api/v1/projects/tasks/${task.id}/custom-field-values`,
        headers: memberHeaders,
        payload: {
          values: [
            { fieldId: validField.id, value: 'não deve persistir' },
            { fieldId: otherField.id, value: 'campo inválido' },
          ],
        },
      });
      expect(failed.statusCode).toBe(400);

      expect(
        await prisma.customFieldValue.count({ where: { taskId: task.id, fieldId: validField.id } })
      ).toBe(0);
      expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).version).toBe(
        initialVersion
      );
      expect(
        await prisma.activity.count({
          where: { taskId: task.id, action: 'task.custom_field_updated' },
        })
      ).toBe(0);

      const applied = await app.inject({
        method: 'PUT',
        url: `/api/v1/projects/tasks/${task.id}/custom-field-values`,
        headers: memberHeaders,
        payload: {
          values: [
            { fieldId: validField.id, value: 'persistido' },
            { fieldId: secondValidField.id, value: 12 },
          ],
        },
      });
      expect(applied.statusCode).toBe(200);
      expect(applied.json().data).toHaveLength(2);

      const stored = await prisma.customFieldValue.findMany({ where: { taskId: task.id } });
      expect(stored).toHaveLength(2);
      expect(
        await prisma.activity.count({
          where: { taskId: task.id, action: 'task.custom_field_updated' },
        })
      ).toBe(2);
      expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).version).toBeGreaterThan(
        initialVersion
      );
    });
  });
});
