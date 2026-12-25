import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import prisma from '../src/db/prisma.js';
import { FollowUpService } from '../src/services/follow-up.service.js';
import { validateFileBuffer } from '../src/utils/file-validator.js';

describe('rotas de atividades PJ39', () => {
  it('registra endpoints de tarefa e /me no inventário protegido', async () => {
    const app = buildApp();
    await app.ready();
    const routes = app.routeInventory ?? [];
    for (const [method, url] of [
      ['GET', '/tasks/:taskId/follow-ups'], ['POST', '/tasks/:taskId/follow-ups'],
      ['GET', '/tasks/:taskId/follow-ups/:id'], ['PATCH', '/tasks/:taskId/follow-ups/:id'],
      ['DELETE', '/tasks/:taskId/follow-ups/:id'], ['POST', '/tasks/:taskId/follow-ups/:id/complete'],
      ['POST', '/tasks/:taskId/follow-ups/:id/reopen'], ['GET', '/me/follow-ups'],
    ]) {
      expect(routes.some(route => route.method === method && route.url === `/api/v1/projects${url}` && route.policy !== 'pendente')).toBe(true);
    }
    await app.close();
  });

  it('busca o próximo follow-up de uma lista em uma única consulta', async () => {
    const query = vi.spyOn(prisma.taskFollowUp, 'findMany').mockResolvedValue([
      { id: 'f1', taskId: 't1', title: 'Ligar', dueAt: new Date('2026-12-27T10:00:00Z'), assigneeName: 'Pessoa' },
    ] as any);
    const result = await FollowUpService.nextByTask(['t1', 't2']);
    expect(query).toHaveBeenCalledTimes(1);
    expect(result.get('t1')).toEqual({ id: 'f1', title: 'Ligar', dueAt: '2026-12-27T10:00:00.000Z', assigneeName: 'Pessoa' });
    query.mockRestore();
  });

  it('recusa assinaturas de áudio fabricadas ou truncadas', () => {
    for (const [filename, bytes] of [
      ['audio.ogg', Buffer.from('OggS-not-an-audio-stream')],
      ['audio.m4a', Buffer.from('0000ftyp-not-mp4')],
      ['audio.webm', Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from('not-webm')])],
    ]) expect(() => validateFileBuffer(bytes, filename)).toThrow();
  });
});
