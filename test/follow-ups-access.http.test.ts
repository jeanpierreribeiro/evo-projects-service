import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import prisma from '../src/db/prisma.js';
import { AuthClient } from '../src/auth/auth-client.js';
import { config } from '../src/config/env.js';
import { FollowUpService } from '../src/services/follow-up.service.js';
import { IntegrationService } from '../src/services/integration.service.js';
import { getStorageProvider } from '../src/storage/index.js';
import { UserActor } from '../src/types/auth.js';
import { createTestJwt } from './helpers/auth.js';

vi.mock('../src/auth/auth-client.js', () => ({
  AuthClient: { validateToken: vi.fn() },
  AuthServiceUnavailableError: class extends Error {},
}));

function buildMultipartPayload(params: {
  filename: string;
  contentType: string;
  content: Buffer;
  fields?: Record<string, string>;
}) {
  const boundary = `----pj39boundary${Date.now()}${Math.random().toString(36).slice(2, 7)}`;
  const chunks: Buffer[] = [];
  for (const [key, value] of Object.entries(params.fields ?? {})) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
        'utf-8'
      )
    );
  }
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${params.filename}"\r\nContent-Type: ${params.contentType}\r\n\r\n`,
      'utf-8'
    ),
    params.content,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf-8')
  );
  return {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat(chunks),
  };
}

describe('PJ39 HTTP: acesso antes de estado, replay, anexos, MCP, upload e contagem constante', () => {
  const app = buildApp();
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  let workspaceId = '';
  let activeProjectId = '';
  let archivedProjectId = '';
  let openColumnId = '';
  let archivedColumnId = '';
  let activeTaskId = '';
  let archivedTaskId = '';
  let principalId = '';
  let serviceKey = '';

  const users = {
    admin: { id: `pj39-admin-${suffix}`, email: `admin-${suffix}@test.local`, name: 'Admin S1f', token: '' },
    memberA: { id: `pj39-membera-${suffix}`, email: `membera-${suffix}@test.local`, name: 'Member A S1f', token: '' },
    memberB: { id: `pj39-memberb-${suffix}`, email: `memberb-${suffix}@test.local`, name: 'Member B S1f', token: '' },
    viewer: { id: `pj39-viewer-${suffix}`, email: `viewer-${suffix}@test.local`, name: 'Viewer S1f', token: '' },
    inactive: { id: `pj39-inactive-${suffix}`, email: `inactive-${suffix}@test.local`, name: 'Inactive S1f', token: '' },
    external: { id: `pj39-external-${suffix}`, email: `external-${suffix}@test.local`, name: 'External S1f', token: '' },
  };

  const userById = new Map<string, { id: string; email: string; name: string }>();
  const uploadedStorageKeys: string[] = [];

  const prevUploadsEnabled = config.projectsUploadsEnabled;
  const prevMcpEnabled = config.projectsMcpEnabled;

  beforeAll(async () => {
    config.projectsUploadsEnabled = true;
    config.projectsMcpEnabled = true;
    for (const u of Object.values(users)) {
      u.token = await createTestJwt({ sub: u.id, email: u.email, name: u.name });
      userById.set(u.id, { id: u.id, email: u.email, name: u.name });
    }

    vi.mocked(AuthClient.validateToken).mockImplementation(async (token: string) => {
      const match = Object.values(users).find((u) => u.token === token);
      if (!match) return { valid: false };
      return { valid: true, user: { id: match.id, email: match.email, name: match.name } } as any;
    });

    const ws = await prisma.workspace.create({
      data: {
        name: `PJ39 Access WS ${suffix}`,
        slug: `pj39-access-ws-${suffix}`,
        members: {
          create: [
            { userId: users.admin.id, email: users.admin.email, name: users.admin.name, role: 'ADMIN', status: 'ACTIVE' },
            { userId: users.memberA.id, email: users.memberA.email, name: users.memberA.name, role: 'MEMBER', status: 'ACTIVE' },
            { userId: users.memberB.id, email: users.memberB.email, name: users.memberB.name, role: 'MEMBER', status: 'ACTIVE' },
            { userId: users.viewer.id, email: users.viewer.email, name: users.viewer.name, role: 'VIEWER', status: 'ACTIVE' },
            { userId: users.inactive.id, email: users.inactive.email, name: users.inactive.name, role: 'ADMIN', status: 'INACTIVE' },
          ],
        },
      },
    });
    workspaceId = ws.id;

    const activeProject = await prisma.project.create({
      data: {
        workspaceId,
        name: `Active Proj ${suffix}`,
        slug: `active-proj-${suffix}`,
        key: `A${Math.floor(Math.random() * 899 + 100)}`,
        taskCounter: 1,
        columns: { create: [{ name: 'Aberta', position: 0, isDoneColumn: false }] },
      },
      include: { columns: true },
    });
    activeProjectId = activeProject.id;
    openColumnId = activeProject.columns[0].id;

    const activeTask = await prisma.task.create({
      data: {
        workspaceId,
        projectId: activeProjectId,
        columnId: openColumnId,
        taskNumber: 1,
        title: 'Tarefa Ativa PJ39',
        assigneeId: users.memberA.id,
        assigneeName: users.memberA.name,
      },
    });
    activeTaskId = activeTask.id;

    const archivedProject = await prisma.project.create({
      data: {
        workspaceId,
        name: `Archived Proj ${suffix}`,
        slug: `archived-proj-${suffix}`,
        key: `Z${Math.floor(Math.random() * 899 + 100)}`,
        isArchived: true,
        archivedAt: new Date(),
        archivedById: users.admin.id,
        taskCounter: 1,
        columns: { create: [{ name: 'Aberta', position: 0, isDoneColumn: false }] },
      },
      include: { columns: true },
    });
    archivedProjectId = archivedProject.id;
    archivedColumnId = archivedProject.columns[0].id;

    const archivedTask = await prisma.task.create({
      data: {
        workspaceId,
        projectId: archivedProjectId,
        columnId: archivedColumnId,
        taskNumber: 1,
        title: 'Tarefa em Projeto Arquivado',
      },
    });
    archivedTaskId = archivedTask.id;

    const adminActor: UserActor = {
      type: 'user',
      id: users.admin.id,
      name: users.admin.name,
      email: users.admin.email,
      role: 'ADMIN',
      tokenWorkspaceId: workspaceId,
    };
    const principal = await IntegrationService.createPrincipal(adminActor, {
      workspaceId,
      name: `MCP Service ${suffix}`,
    });
    principalId = principal.id;
    const cred = await IntegrationService.issueCredential(adminActor, principalId, 7);
    serviceKey = cred.secretKey;
    await IntegrationService.createGrant(adminActor, principalId, {
      workspaceId,
      projectId: activeProjectId,
      tools: ['list_tasks', 'get_task'],
      mode: 'internal',
    });

    await app.ready();
  });

  afterAll(async () => {
    config.projectsUploadsEnabled = prevUploadsEnabled;
    config.projectsMcpEnabled = prevMcpEnabled;
    await app.close();
    for (const key of uploadedStorageKeys) {
      await getStorageProvider().delete(key).catch(() => undefined);
    }
    if (workspaceId) {
      await prisma.idempotencyRecord.deleteMany({ where: { scopeKey: { contains: workspaceId } } }).catch(() => undefined);
      if (principalId) await prisma.servicePrincipal.deleteMany({ where: { id: principalId } }).catch(() => undefined);
      await prisma.workspace.delete({ where: { id: workspaceId } }).catch(() => undefined);
    }
  });

  it('valida acesso antes de estado fechado (TASK_CLOSED), com e sem Idempotency-Key', async () => {
    const url = `/api/v1/projects/tasks/${archivedTaskId}/follow-ups`;
    const payload = { title: 'Em projeto arquivado', dueAt: '2026-12-30T12:00:00.000Z' };

    for (const withKey of [false, true]) {
      const keyHeader = (tag: string) =>
        withKey ? { 'idempotency-key': `pj39-state-${tag}-${suffix}` } : {};

      const extRes = await app.inject({
        method: 'POST',
        url,
        headers: { authorization: `Bearer ${users.external.token}`, ...keyHeader('ext') },
        payload,
      });
      expect(extRes.statusCode).toBe(404);

      const inactRes = await app.inject({
        method: 'POST',
        url,
        headers: { authorization: `Bearer ${users.inactive.token}`, ...keyHeader('inact') },
        payload,
      });
      expect(inactRes.statusCode).toBe(404);

      const viewerRes = await app.inject({
        method: 'POST',
        url,
        headers: { authorization: `Bearer ${users.viewer.token}`, ...keyHeader('viewer') },
        payload,
      });
      expect(viewerRes.statusCode).toBe(403);

      const memberRes = await app.inject({
        method: 'POST',
        url,
        headers: { authorization: `Bearer ${users.memberA.token}`, ...keyHeader('member') },
        payload,
      });
      expect(memberRes.statusCode).toBe(409);
      expect(memberRes.json().code).toBe('TASK_CLOSED');
    }
  });

  it('recusa replay com Idempotency-Key após ator perder permissão ou ser inativado', async () => {
    const replayUserId = `pj39-replay-lost-${suffix}`;
    const replayEmail = `replay-lost-${suffix}@test.local`;
    const replayToken = await createTestJwt({ sub: replayUserId, email: replayEmail, name: 'Replay Lost' });
    const prevImpl = vi.mocked(AuthClient.validateToken).getMockImplementation();
    vi.mocked(AuthClient.validateToken).mockImplementation(async (token: string) => {
      if (token === replayToken) return { valid: true, user: { id: replayUserId, email: replayEmail, name: 'Replay Lost' } } as any;
      return prevImpl ? prevImpl(token) : { valid: false };
    });

    await prisma.workspaceMember.create({
      data: { workspaceId, userId: replayUserId, email: replayEmail, name: 'Replay Lost', role: 'MEMBER', status: 'ACTIVE' },
    });

    const url = `/api/v1/projects/tasks/${activeTaskId}/follow-ups`;
    const headers = { authorization: `Bearer ${replayToken}`, 'idempotency-key': `pj39-lost-${suffix}` };
    const payload = { title: 'Criada antes de perder acesso', dueAt: '2026-12-30T12:00:00.000Z' };

    const created = await app.inject({ method: 'POST', url, headers, payload });
    expect(created.statusCode).toBe(201);

    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId, userId: replayUserId } },
      data: { role: 'VIEWER' },
    });
    const downgradedReplay = await app.inject({ method: 'POST', url, headers, payload });
    expect(downgradedReplay.statusCode).toBe(403);

    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId, userId: replayUserId } },
      data: { status: 'INACTIVE' },
    });
    const inactiveReplay = await app.inject({ method: 'POST', url, headers, payload });
    expect(inactiveReplay.statusCode).toBe(404);
  });

  it('aplica visibilidade de anexos por papel em atividade ativa, anexo solto e atividade excluída', async () => {
    const fuRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/tasks/${activeTaskId}/follow-ups`,
      headers: { authorization: `Bearer ${users.memberA.token}` },
      payload: { title: 'Atividade com anexos', dueAt: '2026-12-30T12:00:00.000Z' },
    });
    expect(fuRes.statusCode).toBe(201);
    const followUp = fuRes.json().data;

    const linkedMp = buildMultipartPayload({
      filename: 'nota-interna.txt',
      contentType: 'text/plain',
      content: Buffer.from('conteudo anexo atividade'),
      fields: { followUpId: followUp.id, isInternal: 'true' },
    });
    const linkedUpload = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/tasks/${activeTaskId}/attachments`,
      headers: { authorization: `Bearer ${users.memberA.token}`, ...linkedMp.headers },
      payload: linkedMp.payload,
    });
    expect(linkedUpload.statusCode).toBe(201);
    const linkedId = linkedUpload.json().data.id;
    const linkedRow = await prisma.attachment.findUniqueOrThrow({ where: { id: linkedId } });
    uploadedStorageKeys.push(linkedRow.storageKey);

    const looseMp = buildMultipartPayload({
      filename: 'solto-interno.txt',
      contentType: 'text/plain',
      content: Buffer.from('anexo solto interno'),
      fields: { isInternal: 'true' },
    });
    const looseUpload = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/tasks/${activeTaskId}/attachments`,
      headers: { authorization: `Bearer ${users.memberA.token}`, ...looseMp.headers },
      payload: looseMp.payload,
    });
    expect(looseUpload.statusCode).toBe(201);
    const looseId = looseUpload.json().data.id;
    const looseRow = await prisma.attachment.findUniqueOrThrow({ where: { id: looseId } });
    uploadedStorageKeys.push(looseRow.storageKey);

    // Atividade ativa: ligado visível para uploader, outro MEMBER, VIEWER e ADMIN;
    // solto visível apenas para uploader e ADMIN.
    for (const [roleName, token, expectsLoose] of [
      ['memberA', users.memberA.token, true],
      ['memberB', users.memberB.token, false],
      ['viewer', users.viewer.token, false],
      ['admin', users.admin.token, true],
    ] as const) {
      const listRes = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/tasks/${activeTaskId}/attachments`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(listRes.statusCode, roleName).toBe(200);
      const ids = listRes.json().data.map((a: any) => a.id);
      expect(ids, `${roleName} deve ver anexo ligado`).toContain(linkedId);
      if (expectsLoose) expect(ids, `${roleName} deve ver anexo solto`).toContain(looseId);
      else expect(ids, `${roleName} não deve ver anexo solto`).not.toContain(looseId);

      const dlLinked = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/attachments/${linkedId}/download`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(dlLinked.statusCode, `${roleName} download ligado`).toBe(200);

      const dlLoose = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/attachments/${looseId}/download`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(dlLoose.statusCode, `${roleName} download solto`).toBe(expectsLoose ? 200 : 404);
    }

    // Exclui atividade logicamente: anexo ligado some da lista e dá 404 no download para todos.
    const delFu = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/tasks/${activeTaskId}/follow-ups/${followUp.id}?version=${followUp.version}`,
      headers: { authorization: `Bearer ${users.memberA.token}` },
    });
    expect(delFu.statusCode).toBe(204);

    for (const [roleName, token] of [
      ['memberA', users.memberA.token],
      ['memberB', users.memberB.token],
      ['viewer', users.viewer.token],
      ['admin', users.admin.token],
    ] as const) {
      const listAfter = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/tasks/${activeTaskId}/attachments`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(listAfter.statusCode).toBe(200);
      expect(listAfter.json().data.map((a: any) => a.id), `${roleName} após exclusão`).not.toContain(linkedId);

      const dlAfter = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/attachments/${linkedId}/download`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(dlAfter.statusCode, `${roleName} download após exclusão`).toBe(404);
    }
  });

  it('projeta MCP sem campos novos do PJ39 para ator usuário e ator serviço', async () => {
    await app.inject({
      method: 'POST',
      url: `/api/v1/projects/tasks/${activeTaskId}/follow-ups`,
      headers: { authorization: `Bearer ${users.admin.token}` },
      payload: { title: 'Follow-up MCP', dueAt: '2026-12-30T12:00:00.000Z' },
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/projects/tasks/${activeTaskId}/comments`,
      headers: { authorization: `Bearer ${users.admin.token}` },
      payload: { content: '<p>Nota <strong>HTML</strong></p>', bodyFormat: 'HTML' },
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/projects/tasks/${activeTaskId}/time-entries`,
      headers: { authorization: `Bearer ${users.admin.token}` },
      payload: { durationMinutes: 30, columnId: openColumnId, description: 'Apontamento MCP' },
    });

    for (const [actorLabel, authHeader] of [
      ['user', `Bearer ${users.admin.token}`],
      ['service', `Bearer ${serviceKey}`],
    ] as const) {
      const listRes = await app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: authHeader },
        payload: {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'list_tasks', arguments: { projectId: activeProjectId } },
        },
      });
      expect(listRes.statusCode, actorLabel).toBe(200);
      const listData = JSON.parse(listRes.json().result.content[0].text);
      expect(listData.tasks.length).toBeGreaterThan(0);
      for (const task of listData.tasks) {
        expect('nextFollowUp' in task, `${actorLabel} list_tasks nextFollowUp`).toBe(false);
      }

      const getRes = await app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: authHeader },
        payload: {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'get_task', arguments: { taskId: activeTaskId } },
        },
      });
      expect(getRes.statusCode, actorLabel).toBe(200);
      const { task } = JSON.parse(getRes.json().result.content[0].text);
      expect('nextFollowUp' in task, `${actorLabel} get_task nextFollowUp`).toBe(false);
      for (const c of task.comments) {
        for (const forbidden of ['bodyFormat', 'contentText', 'contentHtml', 'editedAt', 'originColumnId', 'originColumnName', 'attachments']) {
          expect(forbidden in c, `${actorLabel} comment.${forbidden}`).toBe(false);
        }
      }
      for (const te of task.timeEntries) {
        for (const forbidden of ['columnId', 'columnName', 'followUpId']) {
          expect(forbidden in te, `${actorLabel} timeEntry.${forbidden}`).toBe(false);
        }
      }
    }
  });

  it('retorna 403 em upload com commentId de outro autor e 422 ao exceder 10 anexos no comentário', async () => {
    const commentRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/tasks/${activeTaskId}/comments`,
      headers: { authorization: `Bearer ${users.memberA.token}` },
      payload: { content: 'Comentário do membro A' },
    });
    expect(commentRes.statusCode).toBe(201);
    const commentId = commentRes.json().data.id;

    const mpForbidden = buildMultipartPayload({
      filename: 'terceiro.txt',
      contentType: 'text/plain',
      content: Buffer.from('sem permissao'),
      fields: { commentId },
    });
    const res403 = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/tasks/${activeTaskId}/attachments`,
      headers: { authorization: `Bearer ${users.memberB.token}`, ...mpForbidden.headers },
      payload: mpForbidden.payload,
    });
    expect(res403.statusCode).toBe(403);

    await prisma.attachment.createMany({
      data: Array.from({ length: 10 }, (_, idx) => ({
        workspaceId,
        taskId: activeTaskId,
        commentId,
        isInternal: true,
        storageKey: `test/${suffix}-limit-${idx}.txt`,
        filename: `limit-${idx}.txt`,
        mimeType: 'text/plain',
        sizeBytes: 1,
        hashSha256: '0'.repeat(64),
        uploadedById: users.memberA.id,
      })),
    });

    const mpLimit = buildMultipartPayload({
      filename: 'decimo-primeiro.txt',
      contentType: 'text/plain',
      content: Buffer.from('excede 10'),
      fields: { commentId },
    });
    const res422 = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/tasks/${activeTaskId}/attachments`,
      headers: { authorization: `Bearer ${users.memberA.token}`, ...mpLimit.headers },
      payload: mpLimit.payload,
    });
    expect(res422.statusCode).toBe(422);
    expect(res422.json().code).toBe('ATTACHMENT_NOT_LINKABLE');
  });

  it('mantém contagem constante de consultas de nextFollowUp nas duas listas de tarefas', async () => {
    const proj = await prisma.project.create({
      data: {
        workspaceId,
        name: `Count Proj ${suffix}`,
        slug: `count-proj-${suffix}`,
        key: `C${Math.floor(Math.random() * 899 + 100)}`,
        taskCounter: 1,
        columns: { create: [{ name: 'Aberta', position: 0, isDoneColumn: false }] },
      },
      include: { columns: true },
    });
    const colId = proj.columns[0].id;

    const createTaskWithFollowUp = async (num: number) => {
      const t = await prisma.task.create({
        data: {
          workspaceId,
          projectId: proj.id,
          columnId: colId,
          taskNumber: num,
          title: `Task Count ${num}`,
          assigneeId: users.memberB.id,
          assigneeName: users.memberB.name,
        },
      });
      await FollowUpService.create(
        t.id,
        { title: `FU ${num}`, dueAt: '2026-12-30T12:00:00.000Z', assigneeId: users.memberB.id },
        { type: 'user', id: users.memberB.id, name: users.memberB.name, email: users.memberB.email, role: 'MEMBER', tokenWorkspaceId: workspaceId }
      );
      return t;
    };

    await createTaskWithFollowUp(1);

    const spy = vi.spyOn(prisma.taskFollowUp, 'findMany');
    try {
      spy.mockClear();
      const projOne = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/projects/${proj.id}/tasks`,
        headers: { authorization: `Bearer ${users.memberB.token}` },
      });
      expect(projOne.statusCode).toBe(200);
      expect(projOne.json().data).toHaveLength(1);
      expect(projOne.json().data[0].nextFollowUp?.title).toBe('FU 1');
      const queriesProjOne = spy.mock.calls.length;

      spy.mockClear();
      const myOne = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/workspaces/${workspaceId}/my-tasks`,
        headers: { authorization: `Bearer ${users.memberB.token}` },
      });
      expect(myOne.statusCode).toBe(200);
      const queriesMyOne = spy.mock.calls.length;

      for (let i = 2; i <= 5; i++) await createTaskWithFollowUp(i);

      spy.mockClear();
      const projFive = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/projects/${proj.id}/tasks`,
        headers: { authorization: `Bearer ${users.memberB.token}` },
      });
      expect(projFive.statusCode).toBe(200);
      expect(projFive.json().data).toHaveLength(5);
      expect(spy.mock.calls.length).toBe(queriesProjOne);
      expect(queriesProjOne).toBe(1);

      spy.mockClear();
      const myFive = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/workspaces/${workspaceId}/my-tasks`,
        headers: { authorization: `Bearer ${users.memberB.token}` },
      });
      expect(myFive.statusCode).toBe(200);
      expect(spy.mock.calls.length).toBe(queriesMyOne);
      expect(queriesMyOne).toBe(1);
    } finally {
      spy.mockRestore();
      await prisma.project.delete({ where: { id: proj.id } }).catch(() => undefined);
    }
  });
});
