import prisma from '../../src/db/prisma.js';

export interface PrincipalSemDono {
  id: string;
  name: string;
  isActive: boolean;
  credentials: Array<{
    id: string;
    keyPrefix: string;
    expiresAt: Date;
  }>;
  grants: Array<{
    id: string;
    workspaceId: string;
    projectId: string | null;
    tools: string[];
    mode: string;
    canShare: boolean;
    expiresAt: Date | null;
  }>;
}

type PrincipalReader = Pick<typeof prisma, 'servicePrincipal'>;

/** Lista os principais sem proprietário e suas credenciais e grants ainda ativos. */
export async function inventariarPrincipaisSemDono(
  reader: PrincipalReader = prisma,
  now = new Date()
): Promise<PrincipalSemDono[]> {
  const principals = await reader.servicePrincipal.findMany({
    where: { ownerWorkspaceId: null },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      name: true,
      isActive: true,
      credentials: {
        where: { revokedAt: null, expiresAt: { gt: now } },
        orderBy: { id: 'asc' },
        select: { id: true, keyPrefix: true, expiresAt: true },
      },
      grants: {
        where: {
          revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          workspaceId: true,
          projectId: true,
          tools: true,
          mode: true,
          canShare: true,
          expiresAt: true,
        },
      },
    },
  });

  return principals;
}

function isMain(): boolean {
  const entry = process.argv[1]?.replaceAll('\\', '/');
  return Boolean(entry?.endsWith('/inventario-principais-sem-dono.ts') || entry?.endsWith('/inventario-principais-sem-dono.js'));
}

if (isMain()) {
  inventariarPrincipaisSemDono()
    .then((principals) => {
      console.log(JSON.stringify({ total: principals.length, principals }, null, 2));
    })
    .catch((error: unknown) => {
      console.error('Falha ao inventariar principais sem dono:', error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
