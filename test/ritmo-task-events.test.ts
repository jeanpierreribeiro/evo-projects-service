import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RitmoClient, RitmoFetch } from '../src/ritmo/client.js';
import { fireTaskEvent, publishTaskColumnChange, publishTaskEvent } from '../src/ritmo/task-events.js';
import prisma from '../src/db/prisma.js';

// Sem banco: o prisma é só um dublê com as consultas usadas pelo disparo.
vi.mock('../src/db/prisma.js', () => ({
  default: {
    task: { findUnique: vi.fn() },
    column: { findUnique: vi.fn() },
  },
}));

const taskFindUnique = prisma.task.findUnique as unknown as ReturnType<typeof vi.fn>;
const columnFindUnique = prisma.column.findUnique as unknown as ReturnType<typeof vi.fn>;

function taskRecord(overrides: Record<string, any> = {}) {
  return {
    id: 'tarefa-1',
    taskNumber: 27,
    projectId: 'projeto-1',
    workspaceId: 'workspace-1',
    title: 'Orçamento do cliente',
    priority: 'HIGH',
    version: 3,
    assigneeId: 'usuario-9',
    dueDate: null,
    updatedAt: new Date('2026-03-01T15:30:00.000Z'),
    columnId: 'coluna-fazer',
    column: { id: 'coluna-fazer', name: 'A Fazer', isDoneColumn: false },
    crmLink: { crmContactId: 'contato-42', crmConversationId: 'conversa-7' },
    ...overrides,
  };
}

interface Harness {
  client: RitmoClient;
  calls: { url: string; init: any }[];
  errors: string[];
  warnings: string[];
}

function harness(options: { enabled?: boolean; statuses?: number[] } = {}): Harness {
  const calls: { url: string; init: any }[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  const statuses = options.statuses ?? [200];

  const fetchImpl = vi.fn(async (url: string, init: any) => {
    calls.push({ url, init });
    return { status: statuses[Math.min(calls.length - 1, statuses.length - 1)] };
  });

  const client = new RitmoClient({
    settings: {
      enabled: options.enabled ?? true,
      apiUrl: 'http://ritmo.local/api/v1/ritmo',
      writeKey: 'chave-de-escrita',
    },
    fetchImpl: fetchImpl as unknown as RitmoFetch,
    sleep: async () => undefined,
    logger: { warn: (m: string) => warnings.push(m), error: (m: string) => errors.push(m) },
  });

  return { client, calls, errors, warnings };
}

function sentBody(h: Harness) {
  return JSON.parse(h.calls[h.calls.length - 1].init.body);
}

beforeEach(() => {
  taskFindUnique.mockReset();
  columnFindUnique.mockReset();
});

describe('D8b - disparo dos eventos de tarefa', () => {
  it('publica TASK_CREATED para tarefa criada já com contato do CRM', async () => {
    const h = harness();
    taskFindUnique.mockResolvedValue(taskRecord());

    await expect(publishTaskEvent('TASK_CREATED', 'tarefa-1', { client: h.client })).resolves.toBe('sent');

    expect(taskFindUnique).toHaveBeenCalledTimes(1);
    const body = sentBody(h);
    expect(body.userId).toBe('crm:contato-42');
    expect(body.event).toBe('TASK_CREATED');
    expect(body.properties.taskId).toBe('tarefa-1');
    expect(body.properties.crmConversationId).toBe('conversa-7');
    expect(body.messageId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('não envia nada para tarefa sem contato do CRM vinculado', async () => {
    const h = harness();
    taskFindUnique.mockResolvedValue(taskRecord({ crmLink: null }));

    await expect(publishTaskEvent('TASK_CREATED', 'tarefa-1', { client: h.client })).resolves.toBe('skipped');

    expect(h.calls.length).toBe(0);
  });

  it('não consulta nada quando o Rítmo está desligado', async () => {
    const h = harness({ enabled: false });
    taskFindUnique.mockResolvedValue(taskRecord());

    await expect(publishTaskEvent('TASK_CREATED', 'tarefa-1', { client: h.client })).resolves.toBe('skipped');

    expect(taskFindUnique).not.toHaveBeenCalled();
    expect(h.calls.length).toBe(0);
  });

  it('publica TASK_LINKED quando o vínculo com contato é criado depois', async () => {
    const h = harness();
    taskFindUnique.mockResolvedValue(taskRecord());

    await expect(publishTaskEvent('TASK_LINKED', 'tarefa-1', { client: h.client })).resolves.toBe('sent');

    expect(sentBody(h).event).toBe('TASK_LINKED');
    expect(sentBody(h).userId).toBe('crm:contato-42');
  });

  it('publica TASK_COMPLETED ao entrar numa coluna de conclusão', async () => {
    const h = harness();
    taskFindUnique.mockResolvedValue(
      taskRecord({
        columnId: 'coluna-concluido',
        column: { id: 'coluna-concluido', name: 'Concluído', isDoneColumn: true },
        version: 4,
      })
    );
    columnFindUnique.mockResolvedValue({ isDoneColumn: false });

    await expect(publishTaskColumnChange('tarefa-1', 'coluna-fazer', { client: h.client })).resolves.toBe('sent');

    const body = sentBody(h);
    expect(body.event).toBe('TASK_COMPLETED');
    expect(body.properties.columnName).toBe('Concluído');
    expect(body.properties.completedAt).toBe('2026-03-01T15:30:00.000Z');
  });

  it('publica TASK_REOPENED ao sair de uma coluna de conclusão', async () => {
    const h = harness();
    taskFindUnique.mockResolvedValue(taskRecord({ version: 5 }));
    columnFindUnique.mockResolvedValue({ isDoneColumn: true });

    await expect(publishTaskColumnChange('tarefa-1', 'coluna-concluido', { client: h.client })).resolves.toBe('sent');

    expect(sentBody(h).event).toBe('TASK_REOPENED');
    expect(sentBody(h).properties).not.toHaveProperty('completedAt');
  });

  it('não envia nada entre colunas comuns', async () => {
    const h = harness();
    taskFindUnique.mockResolvedValue(taskRecord({ columnId: 'coluna-revisao' }));
    columnFindUnique.mockResolvedValue({ isDoneColumn: false });

    await expect(publishTaskColumnChange('tarefa-1', 'coluna-fazer', { client: h.client })).resolves.toBe('skipped');

    expect(h.calls.length).toBe(0);
  });

  it('não envia nada quando a coluna não mudou', async () => {
    const h = harness();
    taskFindUnique.mockResolvedValue(taskRecord());

    await expect(publishTaskColumnChange('tarefa-1', 'coluna-fazer', { client: h.client })).resolves.toBe('skipped');

    expect(columnFindUnique).not.toHaveBeenCalled();
    expect(h.calls.length).toBe(0);
  });

  it('gasta as repetições quando o Rítmo responde 5xx', async () => {
    const h = harness({ statuses: [500] });
    taskFindUnique.mockResolvedValue(taskRecord());

    await expect(publishTaskEvent('TASK_CREATED', 'tarefa-1', { client: h.client })).resolves.toBe('failed');

    expect(h.calls.length).toBe(4);
    expect(h.errors.length).toBe(1);
  });

  it('dispara e esquece: erro inesperado não propaga e vai para o log', async () => {
    const h = harness();
    const errors: string[] = [];
    taskFindUnique.mockRejectedValue(new Error('banco fora'));

    expect(() =>
      fireTaskEvent('TASK_CREATED', 'tarefa-1', {
        client: h.client,
        logger: { warn: () => undefined, error: (m: string) => errors.push(m) },
      })
    ).not.toThrow();

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(errors.length).toBe(1);
    expect(errors[0]).toContain('TASK_CREATED');
    expect(errors[0]).toContain('banco fora');
  });
});
