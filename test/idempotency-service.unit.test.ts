import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  records: new Map<string, any>(),
  tx: { marker: 'transaction-client', idempotencyRecord: {} as any },
  findUnique: vi.fn(async ({ where }: any) => state.records.get(where.scopeKey) ?? null),
  delete: vi.fn(async ({ where }: any) => state.records.delete(where.scopeKey)),
  upsert: vi.fn(async ({ where, create, update }: any) => {
    const current = state.records.get(where.scopeKey);
    state.records.set(where.scopeKey, { ...(current ?? create), ...update });
  }),
}));

state.tx.idempotencyRecord = {
  findUnique: state.findUnique,
  delete: state.delete,
  upsert: state.upsert,
};

vi.mock('../src/db/prisma.js', () => ({
  default: {
    idempotencyRecord: {
      findUnique: state.findUnique,
      delete: state.delete,
      upsert: state.upsert,
    },
  },
}));

vi.mock('../src/db/tx.js', () => ({
  withTransaction: async (operation: (tx: any) => Promise<unknown>) => operation(state.tx),
}));

import { IdempotencyService } from '../src/services/idempotency.service.js';

describe('IdempotencyService sem banco', () => {
  afterEach(() => state.records.clear());

  it('trata como nova uma chave expirada mesmo com corpo diferente', async () => {
    const scopeKey = 'actor:workspace:create:expired';
    state.records.set(scopeKey, {
      scopeKey,
      requestHash: 'hash-antigo',
      statusCode: 201,
      responseJson: { id: 'old' },
      expiresAt: new Date(Date.now() - 1000),
    });
    let executions = 0;

    const result = await IdempotencyService.runIdempotent(scopeKey, { title: 'novo' }, async () => {
      executions++;
      return { statusCode: 201, result: { id: 'new' } };
    });

    expect(executions).toBe(1);
    expect(result).toMatchObject({ fromCache: false, result: { id: 'new' } });
  });

  it('passa o tx e grava somente a resposta redigida, preservando a primeira resposta', async () => {
    const scopeKey = 'actor:workspace:create:redact';
    const secretResponse = { shareId: 's1', url: 'https://example.test/secret', pin: '123456' };
    let receivedTx: unknown;

    const first = await IdempotencyService.runIdempotent(
      scopeKey,
      { taskId: 'task-1' },
      async (tx) => {
        receivedTx = tx;
        return { statusCode: 201, result: secretResponse };
      },
      { redact: ({ shareId }) => ({ shareId }) }
    );
    const replay = await IdempotencyService.runIdempotent(
      scopeKey,
      { taskId: 'task-1' },
      async () => ({ statusCode: 201, result: { shareId: 'wrong' } })
    );

    expect(receivedTx).toBe(state.tx);
    expect(first.result).toEqual(secretResponse);
    expect(replay).toMatchObject({ fromCache: true, result: { shareId: 's1' } });
    expect(JSON.stringify(state.records.get(scopeKey).responseJson)).not.toMatch(/123456|example\.test/);
  });

  it('diferencia recursos quando o chamador inclui o alvo no corpo canônico', async () => {
    const scopeKey = 'actor:workspace:create:same-key';
    await IdempotencyService.runIdempotent(scopeKey, { projectId: 'project-a', title: 'Task' }, async () => ({
      statusCode: 201,
      result: { projectId: 'project-a' },
    }));

    await expect(
      IdempotencyService.runIdempotent(scopeKey, { projectId: 'project-b', title: 'Task' }, async () => ({
        statusCode: 201,
        result: { projectId: 'project-b' },
      }))
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' });
  });
});
