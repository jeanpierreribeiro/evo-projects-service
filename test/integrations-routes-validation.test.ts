import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const service = vi.hoisted(() => ({
  createPrincipal: vi.fn(), issueCredential: vi.fn(), revokeCredential: vi.fn(), createGrant: vi.fn(), revokeGrant: vi.fn(),
}));

vi.mock('../src/middlewares/auth.middleware.js', () => ({
  authMiddleware: async (request: any) => {
    request.actor = { type: 'user', id: 'admin', email: 'admin@test', name: 'Admin' };
  },
}));
vi.mock('../src/services/integration.service.js', () => ({ IntegrationService: service }));

import { integrationsRoutes } from '../src/routes/integrations.routes.js';

describe('contrato HTTP de integrações (P4-4, P4-15)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('aceita customer_agent e recusa o nome legado customer_support', async () => {
    service.createGrant.mockResolvedValue({ id: 'grant-1' });
    const route = Fastify();
    await route.register(integrationsRoutes);
    const good = await route.inject({ method: 'POST', url: '/integrations/principals/p1/grants', payload: { workspaceId: 'ws1', tools: ['list_tasks'], mode: 'customer_agent' } });
    const legacy = await route.inject({ method: 'POST', url: '/integrations/principals/p1/grants', payload: { workspaceId: 'ws1', tools: ['list_tasks'], mode: 'customer_support' } });
    expect(good.statusCode).toBe(201);
    expect(legacy.statusCode).toBe(400);
    expect(service.createGrant).toHaveBeenCalledWith(expect.objectContaining({ id: 'admin' }), 'p1', expect.objectContaining({ mode: 'customer_agent' }));
    await route.close();
  });

  it('recusa expiresInDays fracionário, excessivo e string antes de chamar o serviço', async () => {
    const route = Fastify();
    await route.register(integrationsRoutes);
    for (const expiresInDays of [1.5, 366, '30']) {
      const response = await route.inject({ method: 'POST', url: '/integrations/principals/p1/credentials', payload: { expiresInDays } });
      expect(response.statusCode).toBe(400);
    }
    expect(service.issueCredential).not.toHaveBeenCalled();
    await route.close();
  });
});
