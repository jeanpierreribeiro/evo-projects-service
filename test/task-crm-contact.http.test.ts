import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';
import { buildApp } from '../src/app.js';
import prisma from '../src/db/prisma.js';
import { AuthClient } from '../src/auth/auth-client.js';
import { config } from '../src/config/env.js';
import { IntegrationService } from '../src/services/integration.service.js';
import { generateShareToken, hashPin, hashToken } from '../src/share/crypto.js';
import { UserActor } from '../src/types/auth.js';
import { createTestJwt } from './helpers/auth.js';

vi.mock('../src/auth/auth-client.js', () => ({
  AuthClient: { validateToken: vi.fn() },
  AuthServiceUnavailableError: class extends Error {},
}));

describe('PJ39-S1h HTTP: crmContactId no detalhe da tarefa, PATCH/mover, MCP e cartão público', () => {
  const app = buildApp();
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  let workspaceId = '';
  let projectId = '';
  let colOpenId = '';
  let colDoneId = '';
  let linkedTaskId = '';
  let unlinkedTaskId = '';
  let internalPrincipalId = '';
  let customerPrincipalId = '';
  let internalServiceKey = '';
  let customerAgentKey = '';
  let shareRawToken = '';

  const crmInstanceId = `inst-${suffix}`;
  const crmContactId = `contact-${suffix}`;
  const crmConversationId = `conv-${suffix}`;

  const users = {
    admin: { id: `s1h-admin-${suffix}`, email: `admin-${suffix}@test.local`, name: 'Admin S1h', token: '' },
    viewer: { id: `s1h-viewer-${suffix}`, email: `viewer-${suffix}@test.local`, name: 'Viewer S1h', token: '' },
    external: { id: `s1h-ext-${suffix}`, email: `ext-${suffix}@test.local`, name: 'External S1h', token: '' },
  };

  const prevMcpEnabled = config.projectsMcpEnabled;
  const prevSharingEnabled = config.projectsSharingEnabled;

  beforeAll(async () => {
    config.projectsMcpEnabled = true;
    config.projectsSharingEnabled = true;

    for (const u of Object.values(users)) {
      u.token = await createTestJwt({ sub: u.id, email: u.email, name: u.name });
    }

    vi.mocked(AuthClient.validateToken).mockImplementation(async (token: string) => {
      const match = Object.values(users).find((u) => u.token === token);
      if (!match) return { valid: false };
      return { valid: true, user: { id: match.id, email: match.email, name: match.name } } as any;
    });

    const ws = await prisma.workspace.create({
      data: {
        name: `PJ39 S1h WS ${suffix}`,
        slug: `pj39-s1h-ws-${suffix}`,
        members: {
          create: [
            { userId: users.admin.id, email: users.admin.email, name: users.admin.name, role: 'ADMIN', status: 'ACTIVE' },
            { userId: users.viewer.id, email: users.viewer.email, name: users.viewer.name, role: 'VIEWER', status: 'ACTIVE' },
          ],
        },
      },
    });
    workspaceId = ws.id;

    const project = await prisma.project.create({
      data: {
        workspaceId,
        name: `Projeto S1h ${suffix}`,
        key: `S1H${suffix.slice(0, 4).toUpperCase()}`,
        slug: `proj-s1h-${suffix}`,
        columns: {
          create: [
            { name: 'A Fazer', position: 0 },
            { name: 'Concluído', position: 1, isDoneColumn: true },
          ],
        },
      },
      include: { columns: true },
    });
    projectId = project.id;
    colOpenId = project.columns.find((c) => c.position === 0)!.id;
    colDoneId = project.columns.find((c) => c.position === 1)!.id;

    const linkedTask = await prisma.task.create({
      data: {
        workspaceId,
        projectId,
        columnId: colOpenId,
        taskNumber: 1,
        title: 'Tarefa com vínculo CRM',
        position: 0,
        crmLink: {
          create: {
            crmInstanceId,
            crmContactId,
            crmConversationId,
          },
        },
      },
    });
    linkedTaskId = linkedTask.id;

    const unlinkedTask = await prisma.task.create({
      data: {
        workspaceId,
        projectId,
        columnId: colOpenId,
        taskNumber: 2,
        title: 'Tarefa sem vínculo CRM',
        position: 1,
      },
    });
    unlinkedTaskId = unlinkedTask.id;

    const adminActor: UserActor = {
      type: 'user',
      id: users.admin.id,
      email: users.admin.email,
      name: users.admin.name,
    };

    const internalPrincipal = await IntegrationService.createPrincipal(adminActor, {
      workspaceId,
      name: `Service S1h ${suffix}`,
      description: 'Serviço interno S1h',
    });
    internalPrincipalId = internalPrincipal.id;
    const internalCred = await IntegrationService.issueCredential(adminActor, internalPrincipalId, 7);
    internalServiceKey = internalCred.secretKey;
    await IntegrationService.createGrant(adminActor, internalPrincipalId, {
      workspaceId,
      projectId,
      tools: ['get_task', 'list_tasks'],
      mode: 'internal',
    });

    const customerPrincipal = await IntegrationService.createPrincipal(adminActor, {
      workspaceId,
      name: `Customer Agent S1h ${suffix}`,
      description: 'Agente cliente S1h',
    });
    customerPrincipalId = customerPrincipal.id;
    const customerCred = await IntegrationService.issueCredential(adminActor, customerPrincipalId, 7);
    customerAgentKey = customerCred.secretKey;
    await IntegrationService.createGrant(adminActor, customerPrincipalId, {
      workspaceId,
      projectId,
      tools: ['get_task', 'list_tasks'],
      mode: 'customer_agent',
    });

    shareRawToken = generateShareToken();
    const tokenHash = hashToken(shareRawToken);
    const pinHash = await hashPin('123456');
    await prisma.taskShare.create({
      data: {
        workspaceId,
        taskId: linkedTaskId,
        tokenHash,
        pinHash,
        createdByActorType: 'USER',
        createdById: users.admin.id,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        version: 1,
        showDescription: true,
        showSubtasks: true,
        showResources: true,
      },
    });
  });

  afterAll(async () => {
    config.projectsMcpEnabled = prevMcpEnabled;
    config.projectsSharingEnabled = prevSharingEnabled;
    if (workspaceId) {
      await prisma.workspace.delete({ where: { id: workspaceId } }).catch(() => {});
    }
    await app.close();
  });

  it('retorna crmContactId apenas no detalhe (com vínculo, sem vínculo e sem vazar lista ou campos extras)', async () => {
    const linkedRes = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/tasks/${linkedTaskId}`,
      headers: { authorization: `Bearer ${users.admin.token}` },
    });
    expect(linkedRes.statusCode).toBe(200);
    const linkedData = linkedRes.json().data;
    expect(linkedData.crmContactId).toBe(crmContactId);
    expect('crmInstanceId' in linkedData).toBe(false);
    expect('crmConversationId' in linkedData).toBe(false);
    expect('crmLink' in linkedData).toBe(false);

    const unlinkedRes = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/tasks/${unlinkedTaskId}`,
      headers: { authorization: `Bearer ${users.admin.token}` },
    });
    expect(unlinkedRes.statusCode).toBe(200);
    const unlinkedData = unlinkedRes.json().data;
    expect(unlinkedData.crmContactId).toBeNull();
    expect('crmContactId' in unlinkedData).toBe(true);

    const listRes = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/projects/${projectId}/tasks`,
      headers: { authorization: `Bearer ${users.admin.token}` },
    });
    expect(listRes.statusCode).toBe(200);
    for (const item of listRes.json().data) {
      expect('crmContactId' in item).toBe(false);
    }
  });

  it('mantém crmContactId coerente nas respostas de PATCH e mover', async () => {
    const patchLinked = await app.inject({
      method: 'PATCH',
      url: `/api/v1/projects/tasks/${linkedTaskId}`,
      headers: { authorization: `Bearer ${users.admin.token}` },
      payload: { title: 'Tarefa com vínculo editada' },
    });
    expect(patchLinked.statusCode).toBe(200);
    expect(patchLinked.json().data.crmContactId).toBe(crmContactId);

    const patchUnlinked = await app.inject({
      method: 'PATCH',
      url: `/api/v1/projects/tasks/${unlinkedTaskId}`,
      headers: { authorization: `Bearer ${users.admin.token}` },
      payload: { title: 'Tarefa sem vínculo editada' },
    });
    expect(patchUnlinked.statusCode).toBe(200);
    expect(patchUnlinked.json().data.crmContactId).toBeNull();

    const moveLinked = await app.inject({
      method: 'PUT',
      url: `/api/v1/projects/tasks/${linkedTaskId}/move`,
      headers: { authorization: `Bearer ${users.admin.token}` },
      payload: { targetColumnId: colDoneId, targetPosition: 0 },
    });
    expect(moveLinked.statusCode).toBe(200);
    expect(moveLinked.json().data.crmContactId).toBe(crmContactId);

    const moveUnlinked = await app.inject({
      method: 'PUT',
      url: `/api/v1/projects/tasks/${unlinkedTaskId}/move`,
      headers: { authorization: `Bearer ${users.admin.token}` },
      payload: { targetColumnId: colDoneId, targetPosition: 1 },
    });
    expect(moveUnlinked.statusCode).toBe(200);
    expect(moveUnlinked.json().data.crmContactId).toBeNull();
  });

  it('permite leitura para VIEWER e retorna 404 para usuário externo', async () => {
    const viewerRes = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/tasks/${linkedTaskId}`,
      headers: { authorization: `Bearer ${users.viewer.token}` },
    });
    expect(viewerRes.statusCode).toBe(200);
    expect(viewerRes.json().data.crmContactId).toBe(crmContactId);

    const externalRes = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/tasks/${linkedTaskId}`,
      headers: { authorization: `Bearer ${users.external.token}` },
    });
    expect(externalRes.statusCode).toBe(404);
  });

  it('não expõe crmContactId no MCP get_task para usuário, serviço e customer_agent', async () => {
    const actorCases: Array<{ label: string; headers: Record<string, string> }> = [
      { label: 'user', headers: { authorization: `Bearer ${users.admin.token}` } },
      { label: 'service', headers: { authorization: `Bearer ${internalServiceKey}` } },
      {
        label: 'customer_agent',
        headers: {
          authorization: `Bearer ${customerAgentKey}`,
          'x-crm-instance-id': crmInstanceId,
          'x-crm-contact-id': crmContactId,
          'x-crm-conversation-id': crmConversationId,
        },
      },
    ];

    for (const { label, headers } of actorCases) {
      const res = await app.inject({
        method: 'POST',
        url: '/mcp',
        headers,
        payload: {
          jsonrpc: '2.0',
          id: crypto.randomUUID(),
          method: 'tools/call',
          params: { name: 'get_task', arguments: { taskId: linkedTaskId } },
        },
      });
      expect(res.statusCode, label).toBe(200);
      const body = res.json();
      expect(body.result.isError, label).not.toBe(true);
      const { task } = JSON.parse(body.result.content[0].text);
      expect('crmContactId' in task, `${label} get_task crmContactId`).toBe(false);
    }
  });

  it('não expõe crmContactId no cartão público compartilhado', async () => {
    const unlockRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/public/shares/${shareRawToken}/unlock`,
      headers: { 'x-forwarded-for': '198.51.100.77' },
      payload: { pin: '123456' },
    });
    expect(unlockRes.statusCode).toBe(200);
    const { sessionToken } = unlockRes.json();

    const cardRes = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/public/shares/${shareRawToken}/card`,
      headers: { authorization: `Bearer ${sessionToken}` },
    });
    expect(cardRes.statusCode).toBe(200);
    const cardData = cardRes.json().data;
    expect(cardData.taskId).toBe(linkedTaskId);
    expect('crmContactId' in cardData).toBe(false);
  });
});
