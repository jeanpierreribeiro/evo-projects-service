import { describe, expect, it, vi } from 'vitest';
import { lockTaskParents, retryTaskProjectChange } from '../src/services/access.service.js';

function transaction(projects: string[]) {
  const queries: string[] = [];
  const findUnique = vi.fn(async () => ({ workspaceId: 'workspace', projectId: projects[0] }));
  const findUniqueOrThrow = vi.fn(async () => ({ workspaceId: 'workspace', projectId: projects[1] }));
  const $queryRaw = vi.fn(async (strings: TemplateStringsArray, ...values: string[]) => {
    queries.push(`${strings.join('?')} | ${values.join(',')}`);
  });
  return { tx: { task: { findUnique, findUniqueOrThrow }, $queryRaw } as any, queries };
}

describe('travas dos pais da tarefa', () => {
  it('trava workspace, projeto atual e tarefa nessa ordem', async () => {
    const { tx, queries } = transaction(['projeto-a', 'projeto-a']);
    await lockTaskParents(tx, 'tarefa');
    expect(queries).toHaveLength(3);
    expect(queries[0]).toContain('"workspaces"');
    expect(queries[1]).toContain('"projects" WHERE "id"');
    expect(queries[1]).toContain('projeto-a');
    expect(queries[2]).toContain('"tasks"');
  });

  it('recomeça a operação após detectar transferência e limita tentativas', async () => {
    let attempts = 0;
    const value = await retryTaskProjectChange(async () => {
      attempts++;
      const { tx } = transaction(attempts === 1 ? ['a', 'b'] : ['b', 'b']);
      return lockTaskParents(tx, 'tarefa');
    });
    expect(attempts).toBe(2);
    expect(value.projectId).toBe('b');
    attempts = 0;
    await expect(retryTaskProjectChange(async () => {
      attempts++;
      const { tx } = transaction(['a', 'b']);
      return lockTaskParents(tx, 'tarefa');
    })).rejects.toMatchObject({ statusCode: 409, code: 'VERSION_CONFLICT' });
    expect(attempts).toBe(3);
  });
});
