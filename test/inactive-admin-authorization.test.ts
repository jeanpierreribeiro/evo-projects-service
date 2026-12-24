import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import prisma from '../src/db/prisma.js';
import { AuthClient } from '../src/auth/auth-client.js';
import { createTestJwt } from './helpers/auth.js';

vi.mock('../src/auth/auth-client.js', () => ({
  AuthClient: { validateToken: vi.fn() },
  AuthServiceUnavailableError: class AuthServiceUnavailableError extends Error {},
}));

const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const user = { id: `g8-inactive-${suffix}`, email: `g8-${suffix}@test.local`, name: `G8 Admin ${suffix}` };
const app = buildApp();
let workspaceId: string;
let token: string;

beforeAll(async () => {
  const workspace = await prisma.workspace.create({ data: { name: `G8 inactive ${suffix}`, slug: `g8-inactive-${suffix}` } });
  workspaceId = workspace.id;
  await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, email: user.email, name: user.name, role: 'ADMIN', status: 'ACTIVE' } });
  token = await createTestJwt({ sub: user.id, email: user.email, name: user.name });
  (AuthClient.validateToken as any).mockResolvedValue({ valid: true, user: { ...user, role: 'ADMIN' } });
  await app.ready();
});

afterAll(async () => {
  if (workspaceId) await prisma.workspace.delete({ where: { id: workspaceId } }).catch(() => {});
  await app.close();
});

describe('membro ADMIN inativo', () => {
  it('perde autorização em rota comum e em gestão de integrações', async () => {
    const member = await prisma.workspaceMember.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId, userId: user.id } } });
    await prisma.workspaceMember.update({ where: { id: member.id }, data: { status: 'INACTIVE' } });
    const headers = { authorization: `Bearer ${token}` };

    const common = await app.inject({ method: 'GET', url: `/api/v1/projects/workspaces/${workspaceId}`, headers });
    const integration = await app.inject({ method: 'POST', url: '/api/v1/projects/integrations/principals', headers,
      payload: { workspaceId, name: `Denied ${suffix}` } });

    expect(common.statusCode).toBe(404);
    expect(integration.statusCode).toBe(404);
  });
});
