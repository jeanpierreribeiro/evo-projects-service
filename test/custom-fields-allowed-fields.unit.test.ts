import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ForbiddenError } from '../src/errors/app-error.js';

const state = vi.hoisted(() => ({
  getAuthorizedTask: vi.fn(),
  findUnique: vi.fn(),
  findMany: vi.fn(),
  valueUpsert: vi.fn(),
  valueDeleteMany: vi.fn(),
  incrementTaskVersion: vi.fn(),
  activityLog: vi.fn(),
  taskUpdate: vi.fn(),
}));

vi.mock('../src/db/prisma.js', () => ({
  default: {
    customField: { findUnique: state.findUnique, findMany: state.findMany },
    customFieldValue: { upsert: state.valueUpsert, deleteMany: state.valueDeleteMany },
  },
}));
vi.mock('../src/services/access.service.js', () => ({
  AccessService: { getAuthorizedTask: state.getAuthorizedTask },
}));
vi.mock('../src/services/task.service.js', () => ({
  TaskService: { incrementTaskVersion: state.incrementTaskVersion },
}));
vi.mock('../src/services/activity.service.js', () => ({
  ActivityService: { log: state.activityLog },
}));
vi.mock('../src/db/tx.js', () => ({
  withTransaction: (action: (tx: any) => Promise<unknown>) => action({ customFieldValue: { upsert: state.valueUpsert, deleteMany: state.valueDeleteMany }, task: { update: state.taskUpdate } }),
}));

import { CustomFieldService } from '../src/services/custom-field.service.js';

describe('CustomFieldService allowedFields para service actors', () => {
  const actor = { type: 'service' as const, id: 'principal-1', name: 'integration' };
  const task = { id: 'task-1', projectId: 'project-1', workspaceId: 'workspace-1' };
  const field = { id: 'field-a', projectId: 'project-1', name: 'Status', type: 'text', options: [], isPublicEligible: false };

  beforeEach(() => {
    vi.clearAllMocks();
    state.getAuthorizedTask.mockImplementation(async (_taskId, _actor, _action, _workspace, _project, fieldIds) => {
      if (fieldIds?.some((id: string) => id !== 'field-a')) throw new ForbiddenError('Campo não permitido.');
      return task;
    });
    state.findUnique.mockResolvedValue(field);
    state.findMany.mockResolvedValue([field]);
    state.valueUpsert.mockResolvedValue({});
    state.valueDeleteMany.mockResolvedValue({ count: 0 });
    state.incrementTaskVersion.mockResolvedValue(undefined);
    state.activityLog.mockResolvedValue(undefined);
    state.taskUpdate.mockResolvedValue(undefined);
  });

  it('autoriza o campo permitido e nega 403 no campo fora do grant em gravação individual', async () => {
    await expect(CustomFieldService.setTaskCustomFieldValue({ taskId: task.id, fieldId: 'field-a', value: 'open', actor })).resolves.toMatchObject({ fieldId: 'field-a' });
    await expect(CustomFieldService.setTaskCustomFieldValue({ taskId: task.id, fieldId: 'field-b', value: 'closed', actor })).rejects.toBeInstanceOf(ForbiddenError);
    expect(state.getAuthorizedTask).toHaveBeenNthCalledWith(1, task.id, actor, 'edit_task', undefined, undefined, ['field-a']);
    expect(state.getAuthorizedTask).toHaveBeenNthCalledWith(2, task.id, actor, 'edit_task', undefined, undefined, ['field-b']);
  });

  it('autoriza os IDs do lote como um conjunto e nega 403 se um campo não estiver permitido', async () => {
    await expect(CustomFieldService.bulkSetTaskCustomFieldValues({ taskId: task.id, values: [{ fieldId: 'field-a', value: 'open' }], actor })).resolves.toHaveLength(1);
    await expect(CustomFieldService.bulkSetTaskCustomFieldValues({ taskId: task.id, values: [{ fieldId: 'field-a', value: 'open' }, { fieldId: 'field-b', value: 'closed' }], actor })).rejects.toBeInstanceOf(ForbiddenError);
    expect(state.getAuthorizedTask).toHaveBeenNthCalledWith(1, task.id, actor, 'edit_task', undefined, undefined, ['field-a']);
    expect(state.getAuthorizedTask).toHaveBeenNthCalledWith(2, task.id, actor, 'edit_task', undefined, undefined, ['field-a', 'field-b']);
  });
});
