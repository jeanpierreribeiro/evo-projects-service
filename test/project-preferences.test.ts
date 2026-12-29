import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import prisma from '../src/db/prisma.js';
import { AuthClient } from '../src/auth/auth-client.js';
import { createTestJwt } from './helpers/auth.js';

vi.mock('../src/auth/auth-client.js', () => ({
  AuthClient: { validateToken: vi.fn() },
  AuthServiceUnavailableError: class AuthServiceUnavailableError extends Error {},
}));

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const people = {
  admin: { id: `pj34s-${RUN}-admin`, email: `admin-${RUN}@teste.local`, name: 'Admin PJ34S' },
  viewer: { id: `pj34s-${RUN}-viewer`, email: `viewer-${RUN}@teste.local`, name: 'Viewer PJ34S' },
  other: { id: `pj34s-${RUN}-other`, email: `other-${RUN}@teste.local`, name: 'Outro PJ34S' },
};
let workspaceId: string;
let outsideWorkspaceId: string;
let projectId: string;
let otherProjectId: string;
let columnId: string;
let secondColumnId: string;
let otherColumnId: string;
let tokens: Record<keyof typeof people, string>;
let app = buildApp();

const headers = (person: keyof typeof people) => ({ authorization: `Bearer ${tokens[person]}` });
const preferencesUrl = (project: string) => `/api/v1/projects/projects/${project}/preferences/me`;

describe('preferências pessoais do projeto', () => {
  beforeAll(async () => {
    const workspace = await prisma.workspace.create({ data: { name: `PJ34S ${RUN}`, slug: `pj34s-${RUN}` } });
    workspaceId = workspace.id;
    const outsideWorkspace = await prisma.workspace.create({ data: { name: `PJ34S externo ${RUN}`, slug: `pj34s-ext-${RUN}` } });
    outsideWorkspaceId = outsideWorkspace.id;
    await prisma.workspaceMember.createMany({ data: [
      { workspaceId, userId: people.admin.id, email: people.admin.email, name: people.admin.name, role: 'ADMIN', status: 'ACTIVE' },
      { workspaceId, userId: people.viewer.id, email: people.viewer.email, name: people.viewer.name, role: 'VIEWER', status: 'ACTIVE' },
      { workspaceId: outsideWorkspaceId, userId: people.other.id, email: people.other.email, name: people.other.name, role: 'ADMIN', status: 'ACTIVE' },
    ] });
    const project = await prisma.project.create({ data: {
      workspaceId, name: `Projeto PJ34S ${RUN}`, slug: `pj34s-${RUN}`, key: `P${RUN.slice(-5).toUpperCase()}`,
    } });
    projectId = project.id;
    const otherProject = await prisma.project.create({ data: {
      workspaceId, name: `Outro projeto PJ34S ${RUN}`, slug: `pj34s-outro-${RUN}`, key: `Q${RUN.slice(-5).toUpperCase()}`,
    } });
    otherProjectId = otherProject.id;
    columnId = (await prisma.column.create({ data: { projectId, name: 'A fazer' } })).id;
    secondColumnId = (await prisma.column.create({ data: { projectId, name: 'Em andamento' } })).id;
    otherColumnId = (await prisma.column.create({ data: { projectId: otherProjectId, name: 'Outra coluna' } })).id;

    tokens = {
      admin: await createTestJwt({ sub: people.admin.id, email: people.admin.email, name: people.admin.name }),
      viewer: await createTestJwt({ sub: people.viewer.id, email: people.viewer.email, name: people.viewer.name }),
      other: await createTestJwt({ sub: people.other.id, email: people.other.email, name: people.other.name }),
    };
    (AuthClient.validateToken as any).mockImplementation(async (token: string) => {
      const sub = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub as keyof typeof people;
      const person = Object.values(people).find((candidate) => candidate.id === sub)!;
      return { valid: true, user: { ...person, role: 'operator' } };
    });
    app = buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await prisma.projectUserPreference.deleteMany({ where: { projectId: { in: [projectId, otherProjectId] } } });
    await prisma.project.deleteMany({ where: { id: { in: [projectId, otherProjectId] } } });
    await prisma.workspaceMember.deleteMany({ where: { workspaceId: { in: [workspaceId, outsideWorkspaceId] } } });
    await prisma.workspace.deleteMany({ where: { id: { in: [workspaceId, outsideWorkspaceId] } } });
  });

  it('retorna vazio sem criar registro e grava com filtro e deduplicação', async () => {
    const initial = await app.inject({ method: 'GET', url: preferencesUrl(projectId), headers: headers('admin') });
    expect(initial.statusCode).toBe(200);
    expect(initial.json().data).toEqual({ projectId, collapsedColumnIds: [], updatedAt: null });
    expect(await prisma.projectUserPreference.count({ where: { projectId, userId: people.admin.id } })).toBe(0);

    const saved = await app.inject({
      method: 'PUT', url: preferencesUrl(projectId), headers: headers('admin'),
      payload: { collapsedColumnIds: [columnId, otherColumnId, columnId] },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data.collapsedColumnIds).toEqual([columnId]);
    expect(saved.json().data.updatedAt).toEqual(expect.any(String));
    const reread = await app.inject({ method: 'GET', url: preferencesUrl(projectId), headers: headers('admin') });
    expect(reread.json().data.collapsedColumnIds).toEqual([columnId]);
  });

  it('mantém preferências separadas por pessoa e permite que VIEWER grave a própria', async () => {
    const response = await app.inject({ method: 'PUT', url: preferencesUrl(projectId), headers: headers('viewer'), payload: { collapsedColumnIds: [secondColumnId] } });
    expect(response.statusCode).toBe(200);
    const admin = await app.inject({ method: 'GET', url: preferencesUrl(projectId), headers: headers('admin') });
    const viewer = await app.inject({ method: 'GET', url: preferencesUrl(projectId), headers: headers('viewer') });
    expect(admin.json().data.collapsedColumnIds).toEqual([columnId]);
    expect(viewer.json().data.collapsedColumnIds).toEqual([secondColumnId]);
    expect(await prisma.projectUserPreference.count({ where: { projectId } })).toBe(2);
  });

  it('nega leitura e gravação de usuário fora do workspace', async () => {
    const get = await app.inject({ method: 'GET', url: preferencesUrl(projectId), headers: headers('other') });
    const put = await app.inject({ method: 'PUT', url: preferencesUrl(projectId), headers: headers('other'), payload: { collapsedColumnIds: [columnId] } });
    expect(get.statusCode).toBeGreaterThanOrEqual(400);
    expect(put.statusCode).toBeGreaterThanOrEqual(400);
  });

  it('N6: aceita null por HTTP e remove a configuração de backlog', async () => {
    await prisma.project.update({ where: { id: projectId }, data: { backlogColumnId: columnId } });
    const response = await app.inject({ method: 'PATCH', url: `/api/v1/projects/projects/${projectId}`,
      headers: headers('admin'), payload: { backlogColumnId: null } });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.backlogColumnId).toBeNull();
    expect((await prisma.project.findUnique({ where: { id: projectId }, select: { backlogColumnId: true } }))?.backlogColumnId).toBeNull();
  });

  it('remove preferências via cascade ao excluir fisicamente o projeto', async () => {
    await prisma.projectUserPreference.upsert({
      where: { projectId_userId: { projectId, userId: people.admin.id } },
      create: { projectId, userId: people.admin.id, collapsedColumnIds: [columnId] },
      update: { collapsedColumnIds: [columnId] },
    });
    expect(await prisma.projectUserPreference.count({ where: { projectId } })).toBeGreaterThan(0);
    await prisma.project.delete({ where: { id: projectId } });
    expect(await prisma.projectUserPreference.count({ where: { projectId } })).toBe(0);
  });
});
