import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import prisma from '../src/db/prisma.js';
import { TaskService } from '../src/services/task.service.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../src/errors/app-error.js';
import { UserActor } from '../src/types/auth.js';
import { getWorkspaceTodayCivilDate, parseCivilDate } from '../src/utils/dates.js';
import { createTestJwt } from './helpers/auth.js';
import { AuthClient } from '../src/auth/auth-client.js';

// A rota exige sessão viva no Auth; aqui só a validação remota é substituída,
// o Postgres de teste continua sendo o real.
vi.mock('../src/auth/auth-client.js', () => ({
  AuthClient: { validateToken: vi.fn() },
  AuthServiceUnavailableError: class AuthServiceUnavailableError extends Error {},
}));

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

interface WorkspaceFixture {
  suffix: string;
  timezone: string;
  workspaceId: string;
  projectId: string;
  todoColumnId: string;
  doneColumnId: string;
  archivedProjectId: string;
  archivedProjectColumnId: string;
  deletedProjectId: string;
  deletedProjectColumnId: string;
  actor: UserActor;
  otherAssigneeId: string;
  viewer: UserActor;
}

async function createWorkspaceFixture(suffix: string, timezone: string): Promise<WorkspaceFixture> {
  const workspace = await prisma.workspace.create({
    data: {
      name: `PJ11 ${suffix}`,
      slug: `pj11-${RUN}-${suffix}`,
      timezone,
    },
  });

  const adminUserId = `pj11-${RUN}-${suffix}-admin`;
  const otherUserId = `pj11-${RUN}-${suffix}-outro`;
  const viewerUserId = `pj11-${RUN}-${suffix}-viewer`;

  await prisma.workspaceMember.create({
    data: {
      workspaceId: workspace.id,
      userId: adminUserId,
      email: `pj11-${RUN}-${suffix}-admin@teste.local`,
      name: `Admin PJ11 ${suffix}`,
      role: 'ADMIN',
      status: 'ACTIVE',
    },
  });
  await prisma.workspaceMember.create({
    data: {
      workspaceId: workspace.id,
      userId: otherUserId,
      email: `pj11-${RUN}-${suffix}-outro@teste.local`,
      name: `Outro PJ11 ${suffix}`,
      role: 'MEMBER',
      status: 'ACTIVE',
    },
  });
  await prisma.workspaceMember.create({
    data: {
      workspaceId: workspace.id,
      userId: viewerUserId,
      email: `pj11-${RUN}-${suffix}-viewer@teste.local`,
      name: `Viewer PJ11 ${suffix}`,
      role: 'VIEWER',
      status: 'ACTIVE',
    },
  });

  const projectKeySuffix = suffix.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3);

  const project = await prisma.project.create({
    data: {
      workspaceId: workspace.id,
      name: `Projeto PJ11 ${suffix}`,
      slug: `projeto-${suffix}`,
      key: `P11${projectKeySuffix}`,
      taskCounter: 0,
    },
  });

  const todoColumn = await prisma.column.create({
    data: { projectId: project.id, name: 'A fazer', position: 0, isDoneColumn: false },
  });
  const doneColumn = await prisma.column.create({
    data: { projectId: project.id, name: 'Concluído', position: 1, isDoneColumn: true },
  });

  // Projeto arquivado (com coluna própria, pois a coluna pertence ao projeto)
  const archivedProject = await prisma.project.create({
    data: {
      workspaceId: workspace.id,
      name: `Projeto arquivado PJ11 ${suffix}`,
      slug: `projeto-arquivado-${suffix}`,
      key: `A11${projectKeySuffix}`,
      isArchived: true,
      archivedAt: new Date(),
    },
  });
  const archivedColumn = await prisma.column.create({
    data: { projectId: archivedProject.id, name: 'A fazer', position: 0 },
  });

  // Projeto com exclusão lógica
  const deletedProject = await prisma.project.create({
    data: {
      workspaceId: workspace.id,
      name: `Projeto excluído PJ11 ${suffix}`,
      slug: `projeto-excluido-${suffix}`,
      key: `D11${projectKeySuffix}`,
      deletedAt: new Date(),
    },
  });
  const deletedColumn = await prisma.column.create({
    data: { projectId: deletedProject.id, name: 'A fazer', position: 0 },
  });

  return {
    suffix,
    timezone,
    workspaceId: workspace.id,
    projectId: project.id,
    todoColumnId: todoColumn.id,
    doneColumnId: doneColumn.id,
    archivedProjectId: archivedProject.id,
    archivedProjectColumnId: archivedColumn.id,
    deletedProjectId: deletedProject.id,
    deletedProjectColumnId: deletedColumn.id,
    actor: {
      type: 'user',
      id: adminUserId,
      email: `pj11-${RUN}-${suffix}-admin@teste.local`,
      name: `Admin PJ11 ${suffix}`,
      role: 'ADMIN',
    },
    otherAssigneeId: otherUserId,
    viewer: {
      type: 'user',
      id: viewerUserId,
      email: `pj11-${RUN}-${suffix}-viewer@teste.local`,
      name: `Viewer PJ11 ${suffix}`,
      role: 'VIEWER',
    },
  };
}

const taskCounters = new Map<string, number>();

interface CreateTaskOptions {
  fixture: WorkspaceFixture;
  title: string;
  assigneeId?: string;
  dueDate?: string | null;
  columnId?: string;
  projectId?: string;
  deletedAt?: Date | null;
}

async function createTask(options: CreateTaskOptions) {
  const projectId = options.projectId ?? options.fixture.projectId;
  const columnId = options.columnId ?? options.fixture.todoColumnId;
  const nextNumber = (taskCounters.get(projectId) ?? 0) + 1;
  taskCounters.set(projectId, nextNumber);

  return prisma.task.create({
    data: {
      taskNumber: nextNumber,
      workspaceId: options.fixture.workspaceId,
      projectId,
      columnId,
      title: options.title,
      position: nextNumber,
      assigneeId: options.assigneeId ?? options.fixture.actor.id,
      dueDate: options.dueDate ? parseCivilDate(options.dueDate) : null,
      deletedAt: options.deletedAt ?? null,
    },
  });
}

async function destroyWorkspaceFixture(fixture: WorkspaceFixture) {
  const workspaceId = fixture.workspaceId;
  await prisma.activity.deleteMany({ where: { workspaceId } });
  await prisma.notification.deleteMany({ where: { workspaceId } });
  await prisma.task.deleteMany({ where: { workspaceId } });
  await prisma.project.deleteMany({ where: { workspaceId } });
  await prisma.workspaceMember.deleteMany({ where: { workspaceId } });
  await prisma.workspace.delete({ where: { id: workspaceId } });
}

describe('PJ11 - Minhas Tarefas confiável e visão por pessoa', () => {
  let saoPaulo: WorkspaceFixture;
  let kiritimati: WorkspaceFixture;
  let app: ReturnType<typeof buildApp>;
  let authToken: string;

  beforeAll(async () => {
    saoPaulo = await createWorkspaceFixture('sp', 'America/Sao_Paulo');
    kiritimati = await createWorkspaceFixture('kir', 'Pacific/Kiritimati');

    app = buildApp();
    await app.ready();

    authToken = await createTestJwt({
      sub: saoPaulo.actor.id,
      email: saoPaulo.actor.email,
      name: saoPaulo.actor.name,
    });

    (AuthClient.validateToken as any).mockResolvedValue({
      valid: true,
      user: {
        id: saoPaulo.actor.id,
        email: saoPaulo.actor.email,
        name: saoPaulo.actor.name,
        role: 'ADMIN',
      },
    });
  });

  afterAll(async () => {
    await app.close();
    await destroyWorkspaceFixture(kiritimati);
    await destroyWorkspaceFixture(saoPaulo);
  });

  describe('Visibilidade das tarefas de trabalho', () => {
    it('não devolve tarefa com exclusão lógica (deletedAt)', async () => {
      const visivel = await createTask({ fixture: saoPaulo, title: 'Visível no meu dia' });
      const excluida = await createTask({
        fixture: saoPaulo,
        title: 'Excluída logicamente',
        deletedAt: new Date(),
      });

      const resultado = await TaskService.listMyTasks(saoPaulo.workspaceId, saoPaulo.actor);
      const ids = resultado.data.map((t) => t.id);

      expect(ids).toContain(visivel.id);
      expect(ids).not.toContain(excluida.id);
    });

    it('não devolve tarefa de projeto arquivado nem de projeto excluído', async () => {
      const normal = await createTask({ fixture: saoPaulo, title: 'Projeto normal' });
      const projetoArquivado = await createTask({
        fixture: saoPaulo,
        title: 'Projeto arquivado',
        projectId: saoPaulo.archivedProjectId,
        columnId: saoPaulo.archivedProjectColumnId,
      });
      const projetoExcluido = await createTask({
        fixture: saoPaulo,
        title: 'Projeto excluído',
        projectId: saoPaulo.deletedProjectId,
        columnId: saoPaulo.deletedProjectColumnId,
      });

      const resultado = await TaskService.listMyTasks(saoPaulo.workspaceId, saoPaulo.actor);
      const ids = resultado.data.map((t) => t.id);

      expect(ids).toContain(normal.id);
      expect(ids).not.toContain(projetoArquivado.id);
      expect(ids).not.toContain(projetoExcluido.id);
    });

    it('exclui a coluna de conclusão por padrão e a inclui com includeDone', async () => {
      const pendente = await createTask({ fixture: saoPaulo, title: 'Pendente na coluna inicial' });
      const concluida = await createTask({
        fixture: saoPaulo,
        title: 'Concluída na coluna de conclusão',
        columnId: saoPaulo.doneColumnId,
      });

      const padrao = await TaskService.listMyTasks(saoPaulo.workspaceId, saoPaulo.actor);
      expect(padrao.data.map((t) => t.id)).toContain(pendente.id);
      expect(padrao.data.map((t) => t.id)).not.toContain(concluida.id);

      const comString = await TaskService.listMyTasks(saoPaulo.workspaceId, saoPaulo.actor, {
        includeDone: 'true',
      });
      expect(comString.data.map((t) => t.id)).toContain(concluida.id);

      const comBooleano = await TaskService.listMyTasks(saoPaulo.workspaceId, saoPaulo.actor, {
        includeDone: true,
      });
      expect(comBooleano.data.map((t) => t.id)).toContain(concluida.id);

      const explicitoFalso = await TaskService.listMyTasks(saoPaulo.workspaceId, saoPaulo.actor, {
        includeDone: 'false',
      });
      expect(explicitoFalso.data.map((t) => t.id)).not.toContain(concluida.id);
    });
  });

  describe('Visão por pessoa', () => {
    it('ADMIN consulta tarefas de outra pessoa quando assigneeId é informado', async () => {
      const doAtor = await createTask({ fixture: saoPaulo, title: 'Tarefa do ator' });
      const doOutro = await createTask({
        fixture: saoPaulo,
        title: 'Tarefa do outro membro',
        assigneeId: saoPaulo.otherAssigneeId,
      });

      const doAtorResultado = await TaskService.listMyTasks(saoPaulo.workspaceId, saoPaulo.actor);
      const idsDoAtor = doAtorResultado.data.map((t) => t.id);
      expect(idsDoAtor).toContain(doAtor.id);
      expect(idsDoAtor).not.toContain(doOutro.id);

      const doOutroResultado = await TaskService.listMyTasks(saoPaulo.workspaceId, saoPaulo.actor, {
        assigneeId: saoPaulo.otherAssigneeId,
      });
      const idsDoOutro = doOutroResultado.data.map((t) => t.id);
      expect(idsDoOutro).toContain(doOutro.id);
      expect(idsDoOutro).not.toContain(doAtor.id);
      expect(doOutroResultado.data.every((t) => t.assigneeId === saoPaulo.otherAssigneeId)).toBe(true);
    });

    it('aplica a mesma regra de conclusão e visibilidade na visão de outra pessoa para ADMIN', async () => {
      const pendenteDoOutro = await createTask({
        fixture: saoPaulo,
        title: 'Pendente do outro',
        assigneeId: saoPaulo.otherAssigneeId,
      });
      const concluidaDoOutro = await createTask({
        fixture: saoPaulo,
        title: 'Concluída do outro',
        assigneeId: saoPaulo.otherAssigneeId,
        columnId: saoPaulo.doneColumnId,
      });

      const padrao = await TaskService.listMyTasks(saoPaulo.workspaceId, saoPaulo.actor, {
        assigneeId: saoPaulo.otherAssigneeId,
      });
      const ids = padrao.data.map((t) => t.id);
      expect(ids).toContain(pendenteDoOutro.id);
      expect(ids).not.toContain(concluidaDoOutro.id);

      const comConcluidas = await TaskService.listMyTasks(saoPaulo.workspaceId, saoPaulo.actor, {
        assigneeId: saoPaulo.otherAssigneeId,
        includeDone: true,
      });
      expect(comConcluidas.data.map((t) => t.id)).toContain(concluidaDoOutro.id);
    });

    it('nega MEMBER e VIEWER ao consultar outra pessoa, mas permite consultar a si mesmos', async () => {
      await expect(TaskService.listMyTasks(saoPaulo.workspaceId, saoPaulo.viewer, {
        assigneeId: saoPaulo.otherAssigneeId,
      })).rejects.toThrow(ForbiddenError);
      const member: UserActor = {
        type: 'user', id: saoPaulo.otherAssigneeId,
        email: `pj11-${RUN}-saopaulo-outro@teste.local`, name: 'Outro',
      };
      await expect(TaskService.listMyTasks(saoPaulo.workspaceId, member, {
        assigneeId: saoPaulo.viewer.id,
      })).rejects.toThrow(ForbiddenError);
      await expect(TaskService.listMyTasks(saoPaulo.workspaceId, member)).resolves.toBeDefined();
      await expect(TaskService.listMyTasks(saoPaulo.workspaceId, saoPaulo.viewer)).resolves.toBeDefined();
    });

    it('rejeita assigneeId que não é membro do workspace', async () => {
      await expect(
        TaskService.listMyTasks(saoPaulo.workspaceId, saoPaulo.actor, {
          assigneeId: `nao-membro-${RUN}`,
        })
      ).rejects.toThrow(ValidationError);
    });

    it('não deixa um não-membro ler as tarefas do workspace', async () => {
      const forasteiro: UserActor = {
        type: 'user',
        id: `forasteiro-${RUN}`,
        email: `forasteiro-${RUN}@teste.local`,
        name: 'Forasteiro',
      };

      await expect(
        TaskService.listMyTasks(saoPaulo.workspaceId, forasteiro, {
          assigneeId: saoPaulo.otherAssigneeId,
        })
      ).rejects.toThrow(NotFoundError);
    });
  });

  describe('Atraso calculado com o "hoje" do workspace', () => {
    // 2026-01-01T00:30Z: em America/Sao_Paulo (UTC-3) ainda é 2025-12-31,
    // enquanto em Pacific/Kiritimati (UTC+14) já é 2026-01-01.
    const AGORA_FIXO = new Date('2026-01-01T00:30:00Z');

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(AGORA_FIXO);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('marca como vencida só a data anterior ao hoje do workspace', async () => {
      expect(getWorkspaceTodayCivilDate('America/Sao_Paulo')).toBe('2025-12-31');
      expect(getWorkspaceTodayCivilDate('Pacific/Kiritimati')).toBe('2026-01-01');

      const vencidaSP = await createTask({
        fixture: saoPaulo,
        title: 'Vencida em São Paulo',
        dueDate: '2025-12-30',
      });
      const hojeSP = await createTask({
        fixture: saoPaulo,
        title: 'Vence hoje em São Paulo',
        dueDate: '2025-12-31',
      });
      const semPrazoSP = await createTask({
        fixture: saoPaulo,
        title: 'Sem prazo em São Paulo',
        dueDate: null,
      });

      const resultadoSP = await TaskService.listMyTasks(saoPaulo.workspaceId, saoPaulo.actor);
      const porIdSP = new Map(resultadoSP.data.map((t) => [t.id, t]));

      expect(porIdSP.get(vencidaSP.id)?.overdue).toBe(true);
      expect(porIdSP.get(hojeSP.id)?.overdue).toBe(false);
      expect(porIdSP.get(semPrazoSP.id)?.overdue).toBe(false);
      expect(porIdSP.get(hojeSP.id)?.dueDate).toBe('2025-12-31');
    });

    it('usa o fuso do workspace: a mesma data vence em um e não no outro', async () => {
      const mesmaData = '2025-12-31';

      const tarefaSP = await createTask({
        fixture: saoPaulo,
        title: 'Mesma data em São Paulo',
        dueDate: mesmaData,
      });
      const tarefaKir = await createTask({
        fixture: kiritimati,
        title: 'Mesma data em Kiritimati',
        dueDate: mesmaData,
      });

      const resultadoSP = await TaskService.listMyTasks(saoPaulo.workspaceId, saoPaulo.actor);
      const resultadoKir = await TaskService.listMyTasks(kiritimati.workspaceId, kiritimati.actor);

      const emSP = resultadoSP.data.find((t) => t.id === tarefaSP.id);
      const emKir = resultadoKir.data.find((t) => t.id === tarefaKir.id);

      expect(emSP?.overdue).toBe(false);
      expect(emKir?.overdue).toBe(true);
    });

    it('não marca a data de hoje nem a futura do fuso adiantado', async () => {
      const hojeKir = await createTask({
        fixture: kiritimati,
        title: 'Vence hoje em Kiritimati',
        dueDate: '2026-01-01',
      });
      const futuraKir = await createTask({
        fixture: kiritimati,
        title: 'Vence amanhã em Kiritimati',
        dueDate: '2026-01-02',
      });

      const resultado = await TaskService.listMyTasks(kiritimati.workspaceId, kiritimati.actor);
      const porId = new Map(resultado.data.map((t) => [t.id, t]));

      expect(porId.get(hojeKir.id)?.overdue).toBe(false);
      expect(porId.get(futuraKir.id)?.overdue).toBe(false);
    });
  });

  describe('Rota GET /workspaces/:workspaceId/my-tasks', () => {
    const url = (workspaceId: string, query = '') =>
      `/api/v1/projects/workspaces/${workspaceId}/my-tasks${query}`;

    it('aceita assigneeId e includeDone na query string', async () => {
      const doOutroPendente = await createTask({
        fixture: saoPaulo,
        title: 'Rota: pendente do outro',
        assigneeId: saoPaulo.otherAssigneeId,
      });
      const doOutroConcluida = await createTask({
        fixture: saoPaulo,
        title: 'Rota: concluída do outro',
        assigneeId: saoPaulo.otherAssigneeId,
        columnId: saoPaulo.doneColumnId,
      });

      const resposta = await app.inject({
        method: 'GET',
        url: url(
          saoPaulo.workspaceId,
          `?assigneeId=${encodeURIComponent(saoPaulo.otherAssigneeId)}&includeDone=true`
        ),
        headers: { authorization: `Bearer ${authToken}` },
      });

      expect(resposta.statusCode).toBe(200);
      const corpo = resposta.json() as any;
      const ids = corpo.data.map((t: any) => t.id);

      expect(ids).toContain(doOutroPendente.id);
      expect(ids).toContain(doOutroConcluida.id);
      expect(corpo.data.every((t: any) => typeof t.overdue === 'boolean')).toBe(true);
    });

    it('sem includeDone, a rota não devolve a coluna de conclusão', async () => {
      const doOutroConcluida = await createTask({
        fixture: saoPaulo,
        title: 'Rota: concluída sem includeDone',
        assigneeId: saoPaulo.otherAssigneeId,
        columnId: saoPaulo.doneColumnId,
      });

      const resposta = await app.inject({
        method: 'GET',
        url: url(saoPaulo.workspaceId, `?assigneeId=${encodeURIComponent(saoPaulo.otherAssigneeId)}`),
        headers: { authorization: `Bearer ${authToken}` },
      });

      expect(resposta.statusCode).toBe(200);
      const ids = (resposta.json() as any).data.map((t: any) => t.id);
      expect(ids).not.toContain(doOutroConcluida.id);
    });

    it('rejeita includeDone que não é booleano', async () => {
      const resposta = await app.inject({
        method: 'GET',
        url: url(saoPaulo.workspaceId, '?includeDone=sim'),
        headers: { authorization: `Bearer ${authToken}` },
      });

      expect(resposta.statusCode).toBe(400);
      expect(resposta.json().code).toBe('VALIDATION_ERROR');
    });

    it('rejeita assigneeId que não é membro do workspace', async () => {
      const resposta = await app.inject({
        method: 'GET',
        url: url(saoPaulo.workspaceId, `?assigneeId=${encodeURIComponent(`nao-membro-${RUN}`)}`),
        headers: { authorization: `Bearer ${authToken}` },
      });

      expect(resposta.statusCode).toBe(400);
      expect(resposta.json().code).toBe('VALIDATION_ERROR');
    });
  });
});
