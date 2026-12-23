import { describe, expect, it, vi } from 'vitest';
import { inventariarPrincipaisSemDono } from '../scripts/integrations/inventario-principais-sem-dono.js';

describe('inventariarPrincipaisSemDono', () => {
  it('lista principal sem dono, credencial e grant ativos, excluindo principal com dono', async () => {
    const now = new Date('2026-12-23T12:00:00.000Z');
    const ownerless = {
      id: 'principal-ownerless',
      ownerWorkspaceId: null,
      name: 'Legado Ajudantes',
      isActive: true,
      credentials: [{ id: 'credential-1', keyPrefix: 'sp_live_abcd', expiresAt: new Date('2027-01-01T00:00:00.000Z') }],
      grants: [{
        id: 'grant-1',
        workspaceId: 'workspace-1',
        projectId: 'project-1',
        tools: ['get_task'],
        mode: 'internal',
        canShare: false,
        expiresAt: null,
      }],
    };
    const owned = {
      id: 'principal-owned',
      ownerWorkspaceId: 'workspace-2',
      name: 'Principal atual',
      isActive: true,
      credentials: [],
      grants: [],
    };
    const findMany = vi.fn(async (args: any) =>
      [ownerless, owned]
        .filter((principal) => args.where.ownerWorkspaceId === null ? principal.ownerWorkspaceId === null : true)
        .map(({ ownerWorkspaceId: _ownerWorkspaceId, ...principal }) => principal)
    );
    const reader = { servicePrincipal: { findMany } } as any;

    const result = await inventariarPrincipaisSemDono(reader, now);

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { ownerWorkspaceId: null } }));
    expect(findMany.mock.calls[0][0].select.credentials.where).toEqual({
      revokedAt: null,
      expiresAt: { gt: now },
    });
    expect(findMany.mock.calls[0][0].select.grants.where).toEqual({
      revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    });
    expect(result).toEqual([expect.objectContaining({
      id: 'principal-ownerless',
      credentials: [expect.objectContaining({ keyPrefix: 'sp_live_abcd' })],
      grants: [expect.objectContaining({ workspaceId: 'workspace-1', tools: ['get_task'] })],
    })]);
    expect(JSON.stringify(result)).not.toContain('secretHash');
  });
});
