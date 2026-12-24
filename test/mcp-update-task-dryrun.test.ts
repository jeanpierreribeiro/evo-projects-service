import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import { config } from '../src/config/env.js';
import prisma from '../src/db/prisma.js';
import { IntegrationService } from '../src/services/integration.service.js';
import { ProjectService } from '../src/services/project.service.js';
import { TaskService } from '../src/services/task.service.js';
import { UserActor } from '../src/types/auth.js';

// PJ16 — o modo de teste (`dryRun`) do `update_task` do MCP usava a ação
// `write_task`, que não existe na matriz de permissões e devolvia 403 para
// qualquer papel. A ação correta é `edit_task`, a mesma das escritas de tarefa.

const testOrigin = 'http://localhost:5173';

describe('PJ16 - update_task com dryRun no MCP responde sem 403', () => {
  const app = buildApp();
  let workspace: any;
  let project: any;
  let adminActor: UserActor;
  let rawKey: string;
  let principalId: string | null = null;
  const createdTaskIds: string[] = [];

  const createTask = async (title: string) => {
    const task = await TaskService.createTask(project.id, { title }, adminActor);
    createdTaskIds.push(task.id);
    return task;
  };

  const callTool = (args: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: `Bearer ${rawKey}`,
        origin: testOrigin,
      },
      payload: {
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'update_task', arguments: args },
        id: 1,
      },
    });

  beforeAll(async () => {
    config.projectsMcpEnabled = true;

    const ws = await prisma.workspace.findFirst({
      where: {
        slug: 'operacao-principal',
        members: { some: { status: 'ACTIVE', role: 'ADMIN' } },
      },
      include: {
        members: { where: { status: 'ACTIVE', role: 'ADMIN' } },
        projects: { where: { isArchived: false, deletedAt: null }, orderBy: { createdAt: 'asc' } },
      },
    });

    if (!ws || ws.members.length === 0) {
      throw new Error('Ambiente de teste sem workspace ativo.');
    }

    workspace = ws;
    const admin = ws.members[0];
    adminActor = {
      type: 'user',
      id: admin.userId,
      role: 'ADMIN',
      tokenWorkspaceId: ws.id,
    };

    project = ws.projects[0];
    if (!project) {
      project = await ProjectService.createProject(
        ws.id,
        { name: 'Projeto MCP DryRun PJ16' },
        adminActor
      );
    }

    await app.ready();
  });

  beforeEach(async () => {
    const principal = await IntegrationService.createPrincipal(adminActor, {
      workspaceId: workspace.id,
      name: `MCP DryRun Agent PJ16 ${Date.now()} ${Math.random().toString(36).slice(2, 6)}`,
      description: 'Agente de teste do dryRun de update_task',
    });
    principalId = principal.id;

    const credential = await IntegrationService.issueCredential(adminActor, principal.id, 7);
    rawKey = credential.secretKey;

    await IntegrationService.createGrant(adminActor, principal.id, {
      workspaceId: workspace.id,
      tools: ['list_tasks', 'get_task', 'update_task'],
      mode: 'autonomous',
    });
  });

  afterAll(async () => {
    await prisma.notification.deleteMany({ where: { taskId: { in: createdTaskIds } } });
    await prisma.activity.deleteMany({ where: { taskId: { in: createdTaskIds } } });
    await prisma.task.deleteMany({ where: { id: { in: createdTaskIds } } });

    if (principalId) {
      await prisma.integrationGrant.deleteMany({ where: { principalId } });
      await prisma.serviceCredential.deleteMany({ where: { principalId } });
      await prisma.servicePrincipal.delete({ where: { id: principalId } });
    }

    await app.close();
  });

  it('responde dryRun=true, sem 403 e sem persistir a alteração', async () => {
    const task = await createTask('Tarefa do dryRun PJ16');

    const response = await callTool({
      taskId: task.id,
      title: 'Título que não deve ser gravado',
      dryRun: true,
    });

    expect(response.statusCode).toBe(200);
    const json = response.json();
    const parsed = JSON.parse(json.result.content[0].text);
    expect(parsed).toEqual({ dryRun: true, valid: true });

    const after = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
    expect(after.title).toBe('Tarefa do dryRun PJ16');
    expect(after.version).toBe(task.version);
  });

  it('aceita dryRun com os demais campos de update_task', async () => {
    const task = await createTask('Tarefa do dryRun com campos PJ16');

    const response = await callTool({
      taskId: task.id,
      title: 'Outro título',
      dueDate: '2030-01-31',
      expectedVersion: task.version,
      dryRun: true,
    });

    expect(response.statusCode).toBe(200);
    const parsed = JSON.parse(response.json().result.content[0].text);
    expect(parsed.dryRun).toBe(true);
    expect(parsed.valid).toBe(true);

    const after = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
    expect(after.title).toBe('Tarefa do dryRun com campos PJ16');
    expect(after.dueDate).toBeNull();
  });

  it('tarefa de outro workspace continua fora do alcance (404)', async () => {
    const response = await callTool({ taskId: 'task-inexistente-pj16', dryRun: true });

    expect(response.statusCode).toBe(404);
  });

  it('a escrita real de update_task continua funcionando com grant', async () => {
    const task = await createTask('Tarefa do update real PJ16');

    const response = await callTool({ taskId: task.id, title: 'Título gravado PJ16' });

    expect(response.statusCode).toBe(200);
    const parsed = JSON.parse(response.json().result.content[0].text);
    expect(parsed.task.title).toBe('Título gravado PJ16');

    const after = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
    expect(after.title).toBe('Título gravado PJ16');
    expect(after.version).toBe(task.version + 1);
  });
});
