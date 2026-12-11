import { describe, it, expect, vi, beforeEach } from 'vitest';

// Sem banco: prisma, transação, acesso, auditoria e o disparo do Rítmo são dublês.
const mocks = vi.hoisted(() => ({
  fireTaskColumnChange: vi.fn(),
  fireTaskEvent: vi.fn(),
  withTransaction: vi.fn(),
  projectFindUnique: vi.fn(),
  projectFindUniqueOrThrow: vi.fn(),
  getAuthorizedTask: vi.fn(),
  assertCan: vi.fn(),
  activityLog: vi.fn(),
}));

vi.mock('../src/ritmo/task-events.js', () => ({
  fireTaskColumnChange: mocks.fireTaskColumnChange,
  fireTaskEvent: mocks.fireTaskEvent,
}));

vi.mock('../src/db/prisma.js', () => ({
  default: {
    project: {
      findUnique: mocks.projectFindUnique,
      findUniqueOrThrow: mocks.projectFindUniqueOrThrow,
    },
  },
}));

vi.mock('../src/db/tx.js', () => ({
  withTransaction: mocks.withTransaction,
  withProjectLock: vi.fn(),
}));

vi.mock('../src/services/access.service.js', () => ({
  AccessService: {
    getAuthorizedTask: mocks.getAuthorizedTask,
    assertCan: mocks.assertCan,
  },
}));

vi.mock('../src/services/activity.service.js', () => ({
  ActivityService: { log: mocks.activityLog },
}));

vi.mock('../src/dto/task-dto.js', () => ({
  toTaskInternalDTO: (task: any) => task,
}));

const { TransferService } = await import('../src/services/transfer.service.js');

const actor = { type: 'user', id: 'usuario-1', email: 'agente@jpros.local', name: 'Agente' } as any;

function fakeTx() {
  return {
    $executeRawUnsafe: vi.fn(),
    project: { update: vi.fn(async () => ({ key: 'DEST', taskCounter: 5 })) },
    column: { findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => {
      if (where.id === 'coluna-origem') return { isDoneColumn: false };
      if (where.id === 'coluna-destino') return { isDoneColumn: true };
      throw new Error(`Coluna inesperada: ${where.id}`);
    }) },
    taskShare: { updateMany: vi.fn(async () => ({ count: 0 })) },
    taskRelation: { findMany: vi.fn(async () => []), deleteMany: vi.fn() },
    customFieldValue: { findMany: vi.fn(async () => []), update: vi.fn(), delete: vi.fn() },
    task: { update: vi.fn(async () => ({ id: 'tarefa-1', taskNumber: 5 })) },
  };
}

describe('D8b - transferência de projeto dispara a troca de coluna no Rítmo', () => {
  const control = { transactionOpen: false, firedDuringTransaction: null as boolean | null };

  beforeEach(() => {
    mocks.fireTaskColumnChange.mockReset();
    mocks.fireTaskEvent.mockReset();
    mocks.projectFindUnique.mockReset();
    mocks.projectFindUniqueOrThrow.mockReset();
    mocks.withTransaction.mockReset();
    mocks.getAuthorizedTask.mockReset();
    mocks.assertCan.mockReset();
    mocks.activityLog.mockReset();

    control.transactionOpen = false;
    control.firedDuringTransaction = null;

    const tx = fakeTx();
    mocks.withTransaction.mockImplementation(async (fn: any) => {
      control.transactionOpen = true;
      const result = await fn(tx);
      control.transactionOpen = false;
      return result;
    });

    mocks.fireTaskColumnChange.mockImplementation(() => {
      control.firedDuringTransaction = control.transactionOpen;
    });

    mocks.getAuthorizedTask.mockResolvedValue({
      id: 'tarefa-1',
      taskNumber: 7,
      projectId: 'projeto-origem',
      workspaceId: 'workspace-1',
      columnId: 'coluna-origem',
      title: 'Orçamento do cliente',
      priority: 'HIGH',
    });
    mocks.assertCan.mockResolvedValue('ADMIN');
    mocks.projectFindUnique.mockResolvedValue({
      id: 'projeto-destino',
      workspaceId: 'workspace-1',
      key: 'DEST',
      isArchived: false,
      deletedAt: null,
      columns: [{ id: 'coluna-destino', name: 'Concluído', position: 0, isDoneColumn: true }],
      customFields: [],
    });
    mocks.projectFindUniqueOrThrow.mockResolvedValue({ id: 'projeto-origem', name: 'Origem', key: 'ORIG' });
  });

  it('chama fireTaskColumnChange com a coluna de origem, depois do commit', async () => {
    const result = await TransferService.execute({
      taskId: 'tarefa-1',
      targetProjectId: 'projeto-destino',
      targetColumnId: 'coluna-destino',
      actor,
    });

    expect(result.id).toBe('tarefa-1');
    expect(mocks.fireTaskColumnChange).toHaveBeenCalledTimes(1);
    expect(mocks.fireTaskColumnChange).toHaveBeenCalledWith('tarefa-1', 'coluna-origem');
    // fora da transação: o commit já aconteceu quando o disparo ocorre
    expect(control.firedDuringTransaction).toBe(false);
  });

  it('não dispara quando a transferência falha antes do commit', async () => {
    mocks.projectFindUnique.mockResolvedValue(null);

    await expect(
      TransferService.execute({
        taskId: 'tarefa-1',
        targetProjectId: 'projeto-destino',
        targetColumnId: 'coluna-destino',
        actor,
      })
    ).rejects.toThrow();

    expect(mocks.withTransaction).not.toHaveBeenCalled();
    expect(mocks.fireTaskColumnChange).not.toHaveBeenCalled();
  });
});
