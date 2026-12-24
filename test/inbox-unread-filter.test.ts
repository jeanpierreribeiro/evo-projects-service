import fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { inboxRoutes } from '../src/routes/inbox.routes.js';
import { NotificationService } from '../src/services/notification.service.js';

vi.mock('../src/middlewares/auth.middleware.js', () => ({
  authMiddleware: async (request: any) => {
    request.actor = { type: 'user', id: 'user-1', role: 'MEMBER', tokenWorkspaceId: 'ws-1' };
  },
}));

vi.mock('../src/services/notification.service.js', () => ({
  NotificationService: { listByUser: vi.fn() },
}));

describe('GET inbox unreadOnly', () => {
  const app = fastify();

  beforeEach(async () => {
    vi.clearAllMocks();
  });

  it('normaliza unreadOnly=1 para o filtro booleano documentado', async () => {
    (NotificationService.listByUser as any).mockResolvedValue({ data: [] });
    await app.register(inboxRoutes);
    const response = await app.inject({ url: '/workspaces/ws-1/inbox?unreadOnly=1' });

    expect(response.statusCode).toBe(200);
    expect(NotificationService.listByUser).toHaveBeenCalledWith(
      'ws-1',
      expect.objectContaining({ id: 'user-1' }),
      expect.objectContaining({ unreadOnly: true })
    );
  });
});
