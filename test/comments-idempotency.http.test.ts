import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import prisma from '../src/db/prisma.js';
import { AuthClient } from '../src/auth/auth-client.js';
import { createTestJwt } from './helpers/auth.js';
import { executeMcpTool } from '../src/mcp/tools.js';
import { buildPublicCard } from '../src/share/public-card.js';
import type { Actor } from '../src/types/auth.js';

vi.mock('../src/auth/auth-client.js', () => ({
  AuthClient: { validateToken: vi.fn() },
  AuthServiceUnavailableError: class extends Error {},
}));

describe('idempotência e nota HTML só com anexo em comentários', () => {
  const app = buildApp();
  let workspaceId = '';
  let projectId = '';
  let columnId = '';
  let taskId = '';
  let otherTaskId = '';
  let actorId = '';
  let actorName = '';
  let actorEmail = '';
  let otherMemberId = '';
  let otherMemberEmail = '';
  let otherMemberName = '';
  let token = '';
  let otherToken = '';
  const createdAttachmentIds: string[] = [];

  beforeAll(async () => {
    const ws = await prisma.workspace.findFirst({
      where: {
        slug: 'operacao-principal',
        isArchived: false,
        deletedAt: null,
        members: { some: { status: 'ACTIVE', role: 'ADMIN' } },
        projects: { some: { isArchived: false, deletedAt: null, columns: { some: { isDoneColumn: false } } } },
      },
      include: {
        members: { where: { status: 'ACTIVE' }, orderBy: { createdAt: 'asc' } },
        projects: {
          where: { isArchived: false, deletedAt: null },
          include: { columns: { where: { isDoneColumn: false }, orderBy: { position: 'asc' }, take: 1 } },
          take: 1,
        },
      },
    });

    const admin = ws?.members.find((m) => m.role === 'ADMIN');
    const other = ws?.members.find((m) => m.userId !== admin?.userId);
    const project = ws?.projects[0];
    const column = project?.columns[0];
    if (!ws || !admin || !project || !column) {
      throw new Error('Seed operacao-principal ausente.');
    }

    workspaceId = ws.id;
    projectId = project.id;
    columnId = column.id;
    actorId = admin.userId;
    actorName = admin.name || 'Admin';
    actorEmail = admin.email;

    if (other) {
      otherMemberId = other.userId;
      otherMemberEmail = other.email;
      otherMemberName = other.name || 'Membro';
    } else {
      const createdMember = await prisma.workspaceMember.create({
        data: {
          workspaceId,
          userId: `pj39-s1i-member-${Date.now()}`,
          email: `pj39-s1i-member-${Date.now()}@test.local`,
          name: 'Membro Teste S1i',
          role: 'MEMBER',
          status: 'ACTIVE',
        },
      });
      otherMemberId = createdMember.userId;
      otherMemberEmail = createdMember.email;
      otherMemberName = createdMember.name || 'Membro Teste S1i';
    }

    const counter1 = await prisma.project.update({
      where: { id: projectId },
      data: { taskCounter: { increment: 1 } },
      select: { taskCounter: true },
    });
    const task1 = await prisma.task.create({
      data: {
        workspaceId,
        projectId,
        columnId,
        taskNumber: counter1.taskCounter,
        title: 'PJ39-S1i comentários idempotência',
      },
    });
    taskId = task1.id;

    const counter2 = await prisma.project.update({
      where: { id: projectId },
      data: { taskCounter: { increment: 1 } },
      select: { taskCounter: true },
    });
    const task2 = await prisma.task.create({
      data: {
        workspaceId,
        projectId,
        columnId,
        taskNumber: counter2.taskCounter,
        title: 'PJ39-S1i outra tarefa',
      },
    });
    otherTaskId = task2.id;

    token = await createTestJwt({ sub: actorId, email: actorEmail, name: actorName });
    otherToken = await createTestJwt({ sub: otherMemberId, email: otherMemberEmail, name: otherMemberName });

    vi.mocked(AuthClient.validateToken).mockImplementation(async (jwtToken: string) => {
      if (jwtToken === otherToken) {
        return { valid: true, user: { id: otherMemberId, email: otherMemberEmail, name: otherMemberName } } as any;
      }
      return { valid: true, user: { id: actorId, email: actorEmail, name: actorName } } as any;
    });

    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    if (taskId) {
      await prisma.idempotencyRecord.deleteMany({
        where: {
          OR: [
            { scopeKey: { contains: `create_comment:${taskId}:` } },
            { scopeKey: { contains: `create_comment:${otherTaskId}:` } },
          ],
        },
      });
      await prisma.notification.deleteMany({ where: { taskId: { in: [taskId, otherTaskId] } } });
      await prisma.activity.deleteMany({ where: { taskId: { in: [taskId, otherTaskId] } } });
      await prisma.attachment.deleteMany({ where: { id: { in: createdAttachmentIds } } }).catch(() => undefined);
      await prisma.task.deleteMany({ where: { id: { in: [taskId, otherTaskId] } } });
    }
  });

  it('valida Idempotency-Key inválida com 400 IDEMPOTENCY_KEY_INVALID e mantém POST sem chave como antes', async () => {
    const url = `/api/v1/projects/tasks/${taskId}/comments`;
    const emptyKey = await app.inject({
      method: 'POST',
      url,
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': '   ' },
      payload: { content: 'sem chave válida' },
    });
    expect(emptyKey.statusCode).toBe(400);
    expect(emptyKey.json().code).toBe('IDEMPOTENCY_KEY_INVALID');

    const longKey = await app.inject({
      method: 'POST',
      url,
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'k'.repeat(201) },
      payload: { content: 'chave longa' },
    });
    expect(longKey.statusCode).toBe(400);
    expect(longKey.json().code).toBe('IDEMPOTENCY_KEY_INVALID');

    const first = await app.inject({
      method: 'POST',
      url,
      headers: { authorization: `Bearer ${token}` },
      payload: { content: 'sem chave' },
    });
    const second = await app.inject({
      method: 'POST',
      url,
      headers: { authorization: `Bearer ${token}` },
      payload: { content: 'sem chave' },
    });
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(first.json().data.id).not.toBe(second.json().data.id);
  });

  it('faz replay devolvendo comentário atual, recusa corpo diferente (409), isola por ator/tarefa, valida permissão antes e devolve 404 após exclusão', async () => {
    const key = `pj39-s1i-replay-${Date.now()}`;
    const url = `/api/v1/projects/tasks/${taskId}/comments`;
    const headers = { authorization: `Bearer ${token}`, 'idempotency-key': key };
    const payload = { content: 'nota original', mentionUserIds: [] };

    const created = await app.inject({ method: 'POST', url, headers, payload });
    expect(created.statusCode).toBe(201);
    const commentId = created.json().data.id;

    // Edita o comentário para garantir que o replay devolve o estado atual
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/v1/projects/comments/${commentId}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { content: 'nota editada' },
    });
    expect(patched.statusCode).toBe(200);

    const replay = await app.inject({ method: 'POST', url, headers, payload });
    expect(replay.statusCode).toBe(201);
    expect(replay.json().data.id).toBe(commentId);
    expect(replay.json().data.content).toBe('nota editada');
    expect(replay.json().data.editedAt).not.toBeNull();

    // Corpo diferente -> 409 IDEMPOTENCY_KEY_REUSED
    const mismatch = await app.inject({
      method: 'POST',
      url,
      headers,
      payload: { content: 'corpo diferente', mentionUserIds: [] },
    });
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json().code).toBe('IDEMPOTENCY_KEY_REUSED');

    // Mesmo key em outro ator -> cria novo comentário
    const otherActorRes = await app.inject({
      method: 'POST',
      url,
      headers: { authorization: `Bearer ${otherToken}`, 'idempotency-key': key },
      payload,
    });
    expect(otherActorRes.statusCode).toBe(201);
    expect(otherActorRes.json().data.id).not.toBe(commentId);

    // Mesmo key em outra tarefa -> cria novo comentário
    const otherTaskRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/tasks/${otherTaskId}/comments`,
      headers,
      payload,
    });
    expect(otherTaskRes.statusCode).toBe(201);
    expect(otherTaskRes.json().data.id).not.toBe(commentId);

    // Permissão verificada antes do replay: se ator virar VIEWER, replay é recusado com 403
    const memberRow = await prisma.workspaceMember.findFirst({
      where: { workspaceId, userId: otherMemberId },
    });
    const originalRole = memberRow!.role;
    try {
      await prisma.workspaceMember.update({
        where: { id: memberRow!.id },
        data: { role: 'VIEWER' },
      });
      const deniedReplay = await app.inject({
        method: 'POST',
        url,
        headers: { authorization: `Bearer ${otherToken}`, 'idempotency-key': key },
        payload,
      });
      expect(deniedReplay.statusCode).toBe(403);
    } finally {
      await prisma.workspaceMember.update({
        where: { id: memberRow!.id },
        data: { role: originalRole },
      });
    }

    // Comentário excluído -> replay devolve 404 (como nas atividades)
    const deleted = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/comments/${commentId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(deleted.statusCode).toBe(200);

    const deletedReplay = await app.inject({ method: 'POST', url, headers, payload });
    expect(deletedReplay.statusCode).toBe(404);
  });

  it('sob concorrência cria apenas um comentário e notifica menção uma única vez', async () => {
    const key = `pj39-s1i-conc-${Date.now()}`;
    const url = `/api/v1/projects/tasks/${taskId}/comments`;
    const headers = { authorization: `Bearer ${token}`, 'idempotency-key': key };
    const payload = { content: 'nota concorrente', mentionUserIds: [otherMemberId] };

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => app.inject({ method: 'POST', url, headers, payload }))
    );

    expect(responses.every((r) => r.statusCode === 201)).toBe(true);
    const ids = new Set(responses.map((r) => r.json().data.id));
    expect(ids.size).toBe(1);

    const commentId = [...ids][0]!;
    const notifications = await prisma.notification.findMany({
      where: {
        workspaceId,
        userId: otherMemberId,
        dedupKey: `task_mention:${commentId}:${otherMemberId}`,
      },
    });
    expect(notifications).toHaveLength(1);
  });

  it('aceita nota HTML sem texto visível quando há anexo válido no POST e no PATCH, recusa sem texto e sem anexo, e mantém resiliência em DTO, lista, MCP, cartão público e auditoria', async () => {
    const att1 = await prisma.attachment.create({
      data: {
        workspaceId,
        taskId,
        isInternal: true,
        storageKey: `test/${taskId}-empty-1.txt`,
        filename: 'anexo1.txt',
        mimeType: 'text/plain',
        sizeBytes: 12,
        hashSha256: 'a'.repeat(64),
        uploadedById: actorId,
      },
    });
    const att2 = await prisma.attachment.create({
      data: {
        workspaceId,
        taskId,
        isInternal: true,
        storageKey: `test/${taskId}-empty-2.txt`,
        filename: 'anexo2.txt',
        mimeType: 'text/plain',
        sizeBytes: 14,
        hashSha256: 'b'.repeat(64),
        uploadedById: actorId,
      },
    });
    createdAttachmentIds.push(att1.id, att2.id);

    const headers = { authorization: `Bearer ${token}` };
    const url = `/api/v1/projects/tasks/${taskId}/comments`;

    // HTML sem texto e sem anexo -> recusado (400)
    const emptyNoAtt = await app.inject({
      method: 'POST',
      url,
      headers,
      payload: { content: '<p><br></p>', bodyFormat: 'HTML', attachmentIds: [] },
    });
    expect(emptyNoAtt.statusCode).toBe(400);

    // MARKDOWN sem texto mesmo com anexo -> recusado (400)
    const mdNoText = await app.inject({
      method: 'POST',
      url,
      headers,
      payload: { content: '   ', attachmentIds: [att1.id] },
    });
    expect(mdNoText.statusCode).toBe(400);

    // HTML sem texto com anexo inválido -> recusado (422) e não cria nota
    const invalidAtt = await app.inject({
      method: 'POST',
      url,
      headers,
      payload: { content: '', bodyFormat: 'HTML', attachmentIds: ['inexistente'] },
    });
    expect(invalidAtt.statusCode).toBe(422);
    expect(invalidAtt.json().code).toBe('ATTACHMENT_NOT_LINKABLE');

    // POST HTML sem texto visível com anexo válido -> 201
    const created = await app.inject({
      method: 'POST',
      url,
      headers,
      payload: { content: '<p><br></p>', bodyFormat: 'HTML', attachmentIds: [att1.id] },
    });
    expect(created.statusCode).toBe(201);
    const note = created.json().data;
    expect(note.bodyFormat).toBe('HTML');
    expect(note.content).toBe('');
    expect(note.contentText).toBe('');
    expect(note.attachments.map((a: any) => a.id)).toEqual([att1.id]);

    // PATCH que deixaria a nota sem texto e sem anexo -> recusado (400)
    const patchEmpty = await app.inject({
      method: 'PATCH',
      url: `/api/v1/projects/comments/${note.id}`,
      headers,
      payload: { content: '<p><br></p>', bodyFormat: 'HTML', attachmentIds: [] },
    });
    expect(patchEmpty.statusCode).toBe(400);

    // PATCH trocando o anexo mantendo conteúdo vazio -> 200
    const patchWithAtt = await app.inject({
      method: 'PATCH',
      url: `/api/v1/projects/comments/${note.id}`,
      headers,
      payload: { content: '', bodyFormat: 'HTML', attachmentIds: [att2.id] },
    });
    expect(patchWithAtt.statusCode).toBe(200);
    expect(patchWithAtt.json().data.content).toBe('');
    expect(patchWithAtt.json().data.contentText).toBe('');
    expect(patchWithAtt.json().data.attachments.map((a: any) => a.id)).toEqual([att2.id]);

    // Lista de comentários lida com conteúdo vazio
    const listed = await app.inject({ method: 'GET', url, headers });
    expect(listed.statusCode).toBe(200);
    const listedNote = listed.json().data.find((c: any) => c.id === note.id);
    expect(listedNote).toBeDefined();
    expect(listedNote.content).toBe('');
    expect(listedNote.contentText).toBe('');

    // MCP (get_task) lida com conteúdo vazio sem expor campos internos
    const mcpActor: Actor = { type: 'user', id: actorId, email: actorEmail, name: actorName };
    const mcpResult = await executeMcpTool('get_task', { taskId }, mcpActor) as any;
    const mcpComment = mcpResult.task.comments.find((c: any) => c.id === note.id);
    expect(mcpComment).toBeDefined();
    expect(mcpComment.content).toBe('');
    expect(mcpComment.contentText).toBeUndefined();

    // Cartão público lida sem erro e sem expor anexo interno
    const fullTask = await prisma.task.findUnique({
      where: { id: taskId },
      include: { column: true, subtasks: true, resources: true, attachments: true, fieldValues: true },
    });
    const publicCard = buildPublicCard(fullTask, { selectedAttachmentIds: [att2.id] });
    expect(publicCard.attachments).toEqual([]);

    // Auditoria registra comment.created e comment.updated sem expor conteúdo
    const logs = await prisma.activity.findMany({
      where: { taskId, action: { in: ['comment.created', 'comment.updated'] } },
    });
    expect(logs.some((l) => l.action === 'comment.created' && (l.details as any)?.commentId === note.id)).toBe(true);
    expect(logs.some((l) => l.action === 'comment.updated' && (l.details as any)?.commentId === note.id)).toBe(true);
  });
});
