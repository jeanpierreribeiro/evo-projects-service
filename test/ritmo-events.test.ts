import { describe, it, expect } from 'vitest';
import {
  TaskEventSource,
  TaskCrmLinkData,
  buildTaskEventProperties,
  buildTaskMessageId,
  buildTaskTrackEvent,
  eventForColumnChange,
  taskMessageIdSeed,
} from '../src/ritmo/events.js';

const link: TaskCrmLinkData = { crmContactId: 'contato-42', crmConversationId: 'conversa-7' };

function task(overrides: Partial<TaskEventSource> = {}): TaskEventSource {
  return {
    id: 'tarefa-1',
    taskNumber: 27,
    projectId: 'projeto-1',
    workspaceId: 'workspace-1',
    title: 'Orçamento do cliente',
    priority: 'HIGH',
    version: 3,
    assigneeId: 'usuario-9',
    dueDate: new Date('2026-03-10T00:00:00.000Z'),
    updatedAt: new Date('2026-03-01T15:30:00.000Z'),
    completedAt: null,
    column: { id: 'coluna-em-andamento', name: 'Em Andamento', isDoneColumn: false },
    ...overrides,
  };
}

describe('D8b - montagem dos eventos de tarefa', () => {
  it('usa userId = crm:<contato> e as propriedades enxutas do contrato', () => {
    const payload = buildTaskTrackEvent('TASK_CREATED', task(), link);

    expect(payload.userId).toBe('crm:contato-42');
    expect(payload.event).toBe('TASK_CREATED');
    expect(payload.timestamp).toBe('2026-03-01T15:30:00.000Z');
    expect(payload.properties).toEqual({
      taskId: 'tarefa-1',
      taskNumber: 27,
      projectId: 'projeto-1',
      workspaceId: 'workspace-1',
      title: 'Orçamento do cliente',
      columnId: 'coluna-em-andamento',
      columnName: 'Em Andamento',
      priority: 'HIGH',
      assigneeId: 'usuario-9',
      dueDate: '2026-03-10T00:00:00.000Z',
      crmConversationId: 'conversa-7',
    });
  });

  it('omite responsável, vencimento e conversa quando não há', () => {
    const properties = buildTaskEventProperties('TASK_LINKED', task({ assigneeId: null, dueDate: null }), {
      crmContactId: 'contato-42',
    });

    expect(properties).not.toHaveProperty('assigneeId');
    expect(properties).not.toHaveProperty('dueDate');
    expect(properties).not.toHaveProperty('crmConversationId');
    expect(properties).not.toHaveProperty('completedAt');
  });

  it('acrescenta completedAt em TASK_COMPLETED', () => {
    const properties = buildTaskEventProperties(
      'TASK_COMPLETED',
      task({ column: { id: 'coluna-concluido', name: 'Concluído', isDoneColumn: true } }),
      link
    );

    expect(properties.completedAt).toBe('2026-03-01T15:30:00.000Z');
    expect(properties.columnId).toBe('coluna-concluido');
    expect(properties.columnName).toBe('Concluído');
  });

  it('usa o completedAt persistido e mantém updatedAt como fallback', () => {
    const completedAt = '2026-03-02T09:15:00.000Z';
    expect(buildTaskEventProperties('TASK_COMPLETED', task({ completedAt }), link).completedAt).toBe(completedAt);
    expect(buildTaskEventProperties('TASK_COMPLETED', task({ completedAt: null }), link).completedAt)
      .toBe('2026-03-01T15:30:00.000Z');
  });

  it('não leva descrição, comentários nem campos personalizados', () => {
    const properties = buildTaskEventProperties('TASK_CREATED', task(), link);
    const allowed = [
      'taskId',
      'taskNumber',
      'projectId',
      'workspaceId',
      'title',
      'columnId',
      'columnName',
      'priority',
      'assigneeId',
      'dueDate',
      'crmConversationId',
      'completedAt',
    ];

    for (const key of Object.keys(properties)) {
      expect(allowed).toContain(key);
    }
  });

  it('mantém o messageId estável por evento e carimbo', () => {
    const first = buildTaskMessageId('TASK_COMPLETED', task(), link);
    const second = buildTaskMessageId('TASK_COMPLETED', task(), link);

    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('muda o messageId quando a versão da tarefa muda e entre eventos distintos', () => {
    const completedV3 = buildTaskMessageId('TASK_COMPLETED', task({ version: 3 }), link);
    const completedV4 = buildTaskMessageId('TASK_COMPLETED', task({ version: 4 }), link);
    const reopenedV4 = buildTaskMessageId('TASK_REOPENED', task({ version: 4 }), link);

    expect(completedV3).not.toBe(completedV4);
    expect(completedV4).not.toBe(reopenedV4);
  });

  it('carimba TASK_LINKED pelo contato, que não altera a versão da tarefa', () => {
    const seedA = taskMessageIdSeed('TASK_LINKED', task({ version: 7 }), { crmContactId: 'contato-1' });
    const seedB = taskMessageIdSeed('TASK_LINKED', task({ version: 7 }), { crmContactId: 'contato-2' });

    expect(seedA).not.toBe(seedB);
    expect(seedA).toContain('contato-1');
  });

  it('resolve a troca de coluna em conclusão, reabertura ou nada', () => {
    expect(eventForColumnChange(false, true)).toBe('TASK_COMPLETED');
    expect(eventForColumnChange(true, false)).toBe('TASK_REOPENED');
    expect(eventForColumnChange(false, false)).toBeNull();
    expect(eventForColumnChange(true, true)).toBeNull();
  });
});
