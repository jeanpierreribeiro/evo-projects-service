import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  notifyHelperCardEntered,
  CardEnteredTriggerPayload,
} from '../src/services/helpers-trigger.service.js';

const payload: CardEnteredTriggerPayload = {
  targetType: 'PROJECT_COLUMN',
  eventKey: 'project_task:task-1:col:col-2:v3',
  containerId: 'proj-1',
  slotId: 'col-2',
  cardType: 'project_task',
  cardId: 'task-1',
  cardCode: 'PRJ-7',
  actorUserId: 'user-1',
  actorName: 'Ana',
};

const TOKEN = 'token-super-secreto-nao-vazar';

describe('H2-5 - notifyHelperCardEntered', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sem URL ou token, retorna skipped sem chamar fetch', async () => {
    const fetchImpl = vi.fn();

    await expect(
      notifyHelperCardEntered(payload, { helpersUrl: '', internalToken: '', fetchImpl })
    ).resolves.toEqual({ sent: false, skipped: true });

    await expect(
      notifyHelperCardEntered(payload, { helpersUrl: 'http://evo-helpers:3006', fetchImpl })
    ).resolves.toEqual({ sent: false, skipped: true });

    await expect(
      notifyHelperCardEntered(payload, { internalToken: TOKEN, fetchImpl })
    ).resolves.toEqual({ sent: false, skipped: true });

    await expect(notifyHelperCardEntered(payload, { fetchImpl })).resolves.toEqual({
      sent: false,
      skipped: true,
    });

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('envia POST com cabeçalho X-Internal-Service-Token e JSON do payload', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 202 }));

    const result = await notifyHelperCardEntered(payload, {
      helpersUrl: 'http://evo-helpers:3006/',
      internalToken: TOKEN,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result).toEqual({ sent: true, status: 202 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://evo-helpers:3006/api/v1/helpers/internal/triggers/card-entered');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      'X-Internal-Service-Token': TOKEN,
    });
    expect(JSON.parse(String(init.body))).toEqual(payload);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('erro HTTP 500 retorna sent false sem lançar e sem vazar token no console.warn', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImpl = vi.fn(
      async () => new Response(`corpo-confidencial ${TOKEN}`, { status: 500 })
    );

    const result = await notifyHelperCardEntered(payload, {
      helpersUrl: 'http://evo-helpers:3006',
      internalToken: TOKEN,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result).toEqual({ sent: false, status: 500 });
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = warn.mock.calls.flat().map(String).join(' ');
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain('corpo-confidencial');
  });

  it('falha de rede retorna sent false sem lançar e sem vazar token no console.warn', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });

    const result = await notifyHelperCardEntered(payload, {
      helpersUrl: 'http://evo-helpers:3006',
      internalToken: TOKEN,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result.sent).toBe(false);
    expect(result.skipped).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = warn.mock.calls.flat().map(String).join(' ');
    expect(logged).not.toContain(TOKEN);
  });
});
