import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import prisma from '../src/db/prisma.js';

describe('limpeza transacional de principal legado documentada', () => {
  it('limpa um órfão e rejeita um principal com dono sem alterar seus registros', async () => {
    const workspace = await prisma.workspace.findFirst({ select: { id: true } });
    if (!workspace) throw new Error('O teste integrado exige um workspace existente.');
    const source = readFileSync(new URL('../docs/integracoes-principais-legados.md', import.meta.url), 'utf8');
    const block = source.match(/```sql\s+BEGIN;([\s\S]*?)COMMIT;\s+```/)?.[1];
    const cleanupSql = block?.match(/DO \$cleanup\$[\s\S]*?\$cleanup\$;/)?.[0];
    if (!cleanupSql) throw new Error('Bloco SQL de limpeza não encontrado no documento.');
    const runCleanup = (principalId: string) => cleanupSql
      .replace('<ID_DO_PRINCIPAL>', principalId)
      .replace('<OPERADOR>', 'teste-integracao')
      .replace('<TICKET>', 'FX-PJ-G11-test');

    const orphan = await prisma.servicePrincipal.create({ data: { name: `cleanup orphan ${Date.now()}` } });
    await prisma.serviceCredential.create({ data: {
      principalId: orphan.id, keyPrefix: `test-${orphan.id}`, secretHash: `hash-${orphan.id}`,
      expiresAt: new Date(Date.now() + 60_000),
    } });
    await prisma.integrationGrant.create({ data: {
      principalId: orphan.id, workspaceId: workspace.id, tools: ['list_tasks'], mode: 'internal',
    } });
    await prisma.$transaction((tx) => tx.$executeRawUnsafe(runCleanup(orphan.id)));
    const cleaned = await prisma.servicePrincipal.findUnique({
      where: { id: orphan.id }, include: { credentials: true, grants: true },
    });
    expect(cleaned?.ownerWorkspaceId).toBeNull();
    expect(cleaned?.isActive).toBe(false);
    expect(cleaned?.credentials.every((credential) => credential.revokedAt !== null)).toBe(true);
    expect(cleaned?.grants.every((grant) => grant.revokedAt !== null)).toBe(true);

    const owned = await prisma.servicePrincipal.create({
      data: { name: `cleanup owned ${Date.now()}`, ownerWorkspaceId: workspace.id },
    });
    await prisma.serviceCredential.create({ data: {
      principalId: owned.id, keyPrefix: `test-${owned.id}`, secretHash: `hash-${owned.id}`,
      expiresAt: new Date(Date.now() + 60_000),
    } });
    await expect(prisma.$transaction((tx) => tx.$executeRawUnsafe(runCleanup(owned.id))))
      .rejects.toThrow(/ausente ou deixou de ser órfão/);
    const unchanged = await prisma.servicePrincipal.findUnique({
      where: { id: owned.id }, include: { credentials: true },
    });
    expect(unchanged?.isActive).toBe(true);
    expect(unchanged?.credentials[0]?.revokedAt).toBeNull();
  });
});
