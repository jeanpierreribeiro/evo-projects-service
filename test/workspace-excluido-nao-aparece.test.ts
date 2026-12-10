import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import prisma from '../src/db/prisma.js';
import { createTestJwt } from './helpers/auth.js';
import { AuthClient } from '../src/auth/auth-client.js';

// A rota exige sessão viva no Auth; aqui só a validação remota é substituída,
// o Postgres de teste continua sendo o real.
vi.mock('../src/auth/auth-client.js', () => ({
  AuthClient: { validateToken: vi.fn() },
  AuthServiceUnavailableError: class AuthServiceUnavailableError extends Error {},
}));

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const PREFIX = '/api/v1/projects';

interface Person {
  id: string;
  email: string;
  name: string;
}

const principal: Person = {
  id: `pj23-${RUN}-admin`,
  email: `pj23-${RUN}-admin@teste.local`,
  name: `Admin PJ23 ${RUN}`,
};

// Membro exclusivo do workspace que será excluído: depois da exclusão ele não
// pode receber um workspace novo criado por efeito colateral da listagem.
const solitario: Person = {
  id: `pj23-${RUN}-sozinho`,
  email: `pj23-${RUN}-sozinho@teste.local`,
  name: `Sozinho PJ23 ${RUN}`,
};

interface WorkspaceFixture {
  workspaceId: string;
  projectId: string;
  columnId: string;
  doneColumnId: string;
  deletedProjectId: string;
  deletedProjectColumnId: string;
  taskId: string;
  deletedTaskId: string;
}

async function createWorkspace(suffix: string, members: Person[]): Promise<WorkspaceFixture> {
  const workspace = await prisma.workspace.create({
    data: {
      name: `PJ23 ${suffix}`,
      slug: `pj23-${RUN}-${suffix}`,
      timezone: 'America/Sao_Paulo',
    },
  });

  for (const [index, person] of members.entries()) {
    await prisma.workspaceMember.create({
      data: {
        workspaceId: workspace.id,
        userId: person.id,
        email: person.email,
        name: person.name,
        role: index === 0 ? 'ADMIN' : 'MEMBER',
        status: 'ACTIVE',
      },
    });
  }

  const project = await prisma.project.create({
    data: {
      workspaceId: workspace.id,
      name: `Projeto PJ23 ${suffix}`,
      slug: `projeto-${RUN}-${suffix}`,
      key: `P23${suffix.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase()}`,
      taskCounter: 2,
    },
  });

  const column = await prisma.column.create({
    data: { projectId: project.id, name: 'A Fazer', position: 0, isDoneColumn: false },
  });
  const doneColumn = await prisma.column.create({
    data: { projectId: project.id, name: 'Concluído', position: 1, isDoneColumn: true },
  });

  // Projeto com exclusão lógica, com coluna própria (a coluna pertence ao projeto)
  const deletedProject = await prisma.project.create({
    data: {
      workspaceId: workspace.id,
      name: `Projeto excluído PJ23 ${suffix}`,
      slug: `projeto-excluido-${RUN}-${suffix}`,
      key: `E23${suffix.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase()}`,
      taskCounter: 1,
      deletedAt: new Date(),
    },
  });
  const deletedProjectColumn = await prisma.column.create({
    data: { projectId: deletedProject.id, name: 'A Fazer', position: 0, isDoneColumn: false },
  });

  const task = await prisma.task.create({
    data: {
      workspaceId: workspace.id,
      projectId: project.id,
      columnId: column.id,
      title: `Tarefa visível PJ23 ${suffix}`,
      taskNumber: 1,
      position: 1,
      assigneeId: members[0].id,
    },
  });

  const deletedTask = await prisma.task.create({
    data: {
      workspaceId: workspace.id,
      projectId: project.id,
      columnId: column.id,
      title: `Tarefa excluída PJ23 ${suffix}`,
      taskNumber: 2,
      position: 2,
      assigneeId: members[0].id,
      deletedAt: new Date(),
    },
  });

  return {
    workspaceId: workspace.id,
    projectId: project.id,
    columnId: column.id,
    doneColumnId: doneColumn.id,
    deletedProjectId: deletedProject.id,
    deletedProjectColumnId: deletedProjectColumn.id,
    taskId: task.id,
    deletedTaskId: deletedTask.id,
  };
}

async function destroyWorkspace(workspaceId: string) {
  await prisma.activity.deleteMany({ where: { workspaceId } });
  await prisma.notification.deleteMany({ where: { workspaceId } });
  await prisma.task.deleteMany({ where: { workspaceId } });
  await prisma.project.deleteMany({ where: { workspaceId } });
  await prisma.workspaceMember.deleteMany({ where: { workspaceId } });
  await prisma.workspace.delete({ where: { id: workspaceId } });
}

describe('PJ23 - workspace excluído não continua aparecendo', () => {
  let emUso: WorkspaceFixture;
  let excluido: WorkspaceFixture;
  let somenteExcluido: WorkspaceFixture;
  let app: ReturnType<typeof buildApp>;
  const tokens = new Map<string, Person>();

  beforeAll(async () => {
    emUso = await createWorkspace('em-uso', [principal]);
    excluido = await createWorkspace('excluido', [principal]);
    somenteExcluido = await createWorkspace('so-excluido', [solitario]);

    app = buildApp();
    await app.ready();

    for (const person of [principal, solitario]) {
      const token = await createTestJwt({ sub: person.id, email: person.email, name: person.name });
      tokens.set(token, person);
    }

    (AuthClient.validateToken as any).mockImplementation(async (token: string) => {
      const person = tokens.get(token);
      if (!person) return { valid: false, error: 'Token desconhecido' };
      return { valid: true, user: { id: person.id, email: person.email, name: person.name, role: 'ADMIN' } };
    });
  });

  afterAll(async () => {
    await app.close();
    await destroyWorkspace(somenteExcluido.workspaceId);
    await destroyWorkspace(excluido.workspaceId);
    await destroyWorkspace(emUso.workspaceId);
  });

  async function tokenOf(person: Person): Promise<string> {
    for (const [token, owner] of tokens.entries()) {
      if (owner.id === person.id) return token;
    }
    throw new Error('Token de teste não gerado.');
  }

  async function call(person: Person, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown) {
    const token = await tokenOf(person);
    return app.inject({
      method,
      url: `${PREFIX}${url}`,
      headers: {
        authorization: `Bearer ${token}`,
        ...(payload !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(payload !== undefined ? { payload: JSON.stringify(payload) } : {}),
    });
  }

  async function listWorkspaceIds(person: Person): Promise<string[]> {
    const res = await call(person, 'GET', '/workspaces');
    expect(res.statusCode).toBe(200);
    return JSON.parse(res.body).data.map((w: any) => w.id);
  }

  describe('estado inicial (workspace em uso, ainda não excluído)', () => {
    it('a listagem devolve os workspaces do usuário', async () => {
      const ids = await listWorkspaceIds(principal);
      expect(ids).toContain(emUso.workspaceId);
      expect(ids).toContain(excluido.workspaceId);
    });

    it('as rotas do workspace respondem 200 antes da exclusão', async () => {
      const projects = await call(principal, 'GET', `/workspaces/${excluido.workspaceId}/projects`);
      expect(projects.statusCode).toBe(200);
      expect(JSON.parse(projects.body).data.map((p: any) => p.id)).toContain(excluido.projectId);

      const dashboard = await call(principal, 'GET', `/workspaces/${excluido.workspaceId}/dashboard`);
      expect(dashboard.statusCode).toBe(200);

      const workspace = await call(principal, 'GET', `/workspaces/${excluido.workspaceId}`);
      expect(workspace.statusCode).toBe(200);

      const members = await call(principal, 'GET', `/workspaces/${excluido.workspaceId}/members`);
      expect(members.statusCode).toBe(200);
    });
  });

  describe('exclusão lógica (soft delete) preservada', () => {
    it('DELETE grava deletedAt, deletedById e deletionReason sem apagar o registro', async () => {
      const res = await call(principal, 'DELETE', `/workspaces/${excluido.workspaceId}`, {
        reason: 'ensaio PJ23',
      });
      expect(res.statusCode).toBe(200);

      const row = await prisma.workspace.findUnique({ where: { id: excluido.workspaceId } });
      expect(row).not.toBeNull();
      expect(row?.deletedAt).not.toBeNull();
      expect(row?.deletedById).toBe(principal.id);
      expect(row?.deletionReason).toBe('ensaio PJ23');
    });

    it('a atividade workspace.deleted continua registrada', async () => {
      const atividade = await prisma.activity.findFirst({
        where: { workspaceId: excluido.workspaceId, action: 'workspace.deleted' },
      });
      expect(atividade).not.toBeNull();
    });

    it('os dados do workspace excluído continuam no banco (projetos e tarefas)', async () => {
      const projetos = await prisma.project.count({
        where: { workspaceId: excluido.workspaceId, deletedAt: null },
      });
      expect(projetos).toBeGreaterThan(0);

      const tarefas = await prisma.task.count({
        where: { workspaceId: excluido.workspaceId, deletedAt: null },
      });
      expect(tarefas).toBeGreaterThan(0);
    });
  });

  describe('depois da exclusão: o workspace não aparece mais', () => {
    it('GET /workspaces não devolve o workspace excluído', async () => {
      const ids = await listWorkspaceIds(principal);
      expect(ids).toContain(emUso.workspaceId);
      expect(ids).not.toContain(excluido.workspaceId);
    });

    it('o workspace que não foi excluído continua na listagem, com as contagens', async () => {
      const res = await call(principal, 'GET', '/workspaces');
      const emUsoNaLista = JSON.parse(res.body).data.find((w: any) => w.id === emUso.workspaceId);
      expect(emUsoNaLista).toBeDefined();
      expect(emUsoNaLista._count.projects).toBeGreaterThanOrEqual(1);
    });

    it('GET /workspaces/:id responde 404', async () => {
      const res = await call(principal, 'GET', `/workspaces/${excluido.workspaceId}`);
      expect(res.statusCode).toBe(404);
    });

    it('GET /workspaces/:id/projects responde 404', async () => {
      const res = await call(principal, 'GET', `/workspaces/${excluido.workspaceId}/projects`);
      expect(res.statusCode).toBe(404);
    });

    it('GET /workspaces/:id/dashboard responde 404', async () => {
      const res = await call(principal, 'GET', `/workspaces/${excluido.workspaceId}/dashboard`);
      expect(res.statusCode).toBe(404);
    });

    it('GET /workspaces/:id/activities responde 404', async () => {
      const res = await call(principal, 'GET', `/workspaces/${excluido.workspaceId}/activities`);
      expect(res.statusCode).toBe(404);
    });

    it('GET /workspaces/:id/members responde 404', async () => {
      const res = await call(principal, 'GET', `/workspaces/${excluido.workspaceId}/members`);
      expect(res.statusCode).toBe(404);
    });

    it('GET /workspaces/:id/my-tasks responde 404', async () => {
      const res = await call(principal, 'GET', `/workspaces/${excluido.workspaceId}/my-tasks`);
      expect(res.statusCode).toBe(404);
    });

    it('POST /workspaces/:id/projects responde 404 (não cria projeto em workspace excluído)', async () => {
      const res = await call(principal, 'POST', `/workspaces/${excluido.workspaceId}/projects`, {
        name: 'Projeto em workspace excluído',
      });
      expect(res.statusCode).toBe(404);

      const criados = await prisma.project.count({
        where: { workspaceId: excluido.workspaceId, name: 'Projeto em workspace excluído' },
      });
      expect(criados).toBe(0);
    });

    it('as rotas do workspace normal continuam respondendo 200', async () => {
      for (const url of [
        `/workspaces/${emUso.workspaceId}`,
        `/workspaces/${emUso.workspaceId}/projects`,
        `/workspaces/${emUso.workspaceId}/dashboard`,
        `/workspaces/${emUso.workspaceId}/activities`,
        `/workspaces/${emUso.workspaceId}/members`,
        `/workspaces/${emUso.workspaceId}/my-tasks`,
      ]) {
        const res = await call(principal, 'GET', url);
        expect(res.statusCode, url).toBe(200);
      }
    });

    it('quem só tinha o workspace excluído fica sem workspaces e não ganha um "Principal" de brinde', async () => {
      const res = await call(solitario, 'DELETE', `/workspaces/${somenteExcluido.workspaceId}`, {
        reason: 'ensaio PJ23',
      });
      expect(res.statusCode).toBe(200);

      const ids = await listWorkspaceIds(solitario);
      expect(ids).toEqual([]);

      const criados = await prisma.workspace.findMany({
        where: { members: { some: { userId: solitario.id } }, deletedAt: null },
      });
      expect(criados).toEqual([]);
    });
  });

  describe('mesmo critério de visibilidade para projeto e tarefa excluídos', () => {
    it('GET /workspaces/:id/projects não devolve projeto excluído', async () => {
      const res = await call(principal, 'GET', `/workspaces/${emUso.workspaceId}/projects`);
      expect(res.statusCode).toBe(200);
      const ids = JSON.parse(res.body).data.map((p: any) => p.id);
      expect(ids).toContain(emUso.projectId);
      expect(ids).not.toContain(emUso.deletedProjectId);
    });

    it('GET /projects/:id de projeto excluído responde 404', async () => {
      const res = await call(principal, 'GET', `/projects/${emUso.deletedProjectId}`);
      expect(res.statusCode).toBe(404);
    });

    it('GET /projects/:projectId/tasks não devolve tarefa excluída', async () => {
      const res = await call(principal, 'GET', `/projects/${emUso.projectId}/tasks`);
      expect(res.statusCode).toBe(200);
      const ids = JSON.parse(res.body).data.map((t: any) => t.id);
      expect(ids).toContain(emUso.taskId);
      expect(ids).not.toContain(emUso.deletedTaskId);
    });

    it('GET /tasks/:id de tarefa excluída responde 404', async () => {
      const res = await call(principal, 'GET', `/tasks/${emUso.deletedTaskId}`);
      expect(res.statusCode).toBe(404);
    });
  });
});
