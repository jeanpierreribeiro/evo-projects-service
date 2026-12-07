import { describe, it, expect, vi } from 'vitest';
import { RitmoClient, DEFAULT_RETRY_DELAYS_MS, RitmoFetch } from '../src/ritmo/client.js';
import { ritmoSettings, RITMO_DEFAULT_API_URL } from '../src/ritmo/config.js';

const payload = {
  userId: 'crm:contato-1',
  event: 'TASK_CREATED' as const,
  messageId: '5f0d8e1a-0000-5000-8000-000000000000',
  timestamp: '2026-12-07T12:00:00.000Z',
  properties: { taskId: 'tarefa-1' },
};

interface Harness {
  client: RitmoClient;
  fetchImpl: ReturnType<typeof vi.fn>;
  calls: { url: string; init: any }[];
  sleeps: number[];
  warnings: string[];
  errors: string[];
}

function harness(options: {
  statuses?: number[];
  throwError?: Error;
  enabled?: boolean;
  writeKey?: string;
  apiUrl?: string;
} = {}): Harness {
  const calls: { url: string; init: any }[] = [];
  const sleeps: number[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];
  const statuses = options.statuses ?? [200];

  const fetchImpl = vi.fn(async (url: string, init: any) => {
    calls.push({ url, init });
    if (options.throwError) throw options.throwError;
    const status = statuses[Math.min(calls.length - 1, statuses.length - 1)];
    return { status };
  });

  const client = new RitmoClient({
    settings: {
      enabled: options.enabled ?? true,
      apiUrl: options.apiUrl ?? 'http://ritmo.local/api/v1/ritmo',
      writeKey: options.writeKey ?? 'chave-de-escrita',
    },
    fetchImpl: fetchImpl as unknown as RitmoFetch,
    sleep: async (ms: number) => {
      sleeps.push(ms);
    },
    logger: {
      warn: (message: string) => warnings.push(message),
      error: (message: string) => errors.push(message),
    },
  });

  return { client, fetchImpl, calls, sleeps, warnings, errors };
}

describe('D8b - cliente do Rítmo (track)', () => {
  it('envia o corpo do Dittofeed com autenticação Basic e tempo limite', async () => {
    const h = harness();

    await expect(h.client.track(payload)).resolves.toBe('sent');

    expect(h.fetchImpl).toHaveBeenCalledTimes(1);
    expect(h.calls[0].url).toBe('http://ritmo.local/api/v1/ritmo/public/apps/track');
    expect(h.calls[0].init.method).toBe('POST');
    expect(h.calls[0].init.headers.authorization).toBe('Basic chave-de-escrita');
    expect(h.calls[0].init.headers['content-type']).toBe('application/json');
    expect(JSON.parse(h.calls[0].init.body)).toEqual(payload);
    expect(h.calls[0].init.signal).toBeDefined();
    expect(h.sleeps).toEqual([]);
  });

  it('usa a chave como veio quando já traz o prefixo Basic', async () => {
    const h = harness({ writeKey: 'Basic abc123' });

    await h.client.track(payload);

    expect(h.calls[0].init.headers.authorization).toBe('Basic abc123');
  });

  it('repete em 5xx com espera crescente até dar certo', async () => {
    const h = harness({ statuses: [500, 502, 200] });

    await expect(h.client.track(payload)).resolves.toBe('sent');

    expect(h.fetchImpl).toHaveBeenCalledTimes(3);
    expect(h.sleeps).toEqual([1000, 4000]);
  });

  it('desiste depois das tentativas previstas em 5xx', async () => {
    const h = harness({ statuses: [500] });

    await expect(h.client.track(payload)).resolves.toBe('failed');

    expect(h.fetchImpl).toHaveBeenCalledTimes(DEFAULT_RETRY_DELAYS_MS.length + 1);
    expect(h.sleeps).toEqual([1000, 4000, 16000]);
    expect(h.errors.length).toBe(1);
  });

  it('não repete em 4xx', async () => {
    const h = harness({ statuses: [422] });

    await expect(h.client.track(payload)).resolves.toBe('dropped');

    expect(h.fetchImpl).toHaveBeenCalledTimes(1);
    expect(h.sleeps).toEqual([]);
    expect(h.errors.length).toBe(1);
  });

  it('repete em erro de rede', async () => {
    const h = harness({ throwError: new Error('ECONNREFUSED') });

    await expect(h.client.track(payload)).resolves.toBe('failed');

    expect(h.fetchImpl).toHaveBeenCalledTimes(DEFAULT_RETRY_DELAYS_MS.length + 1);
    expect(h.sleeps).toEqual([1000, 4000, 16000]);
  });

  it('não envia e avisa uma única vez quando está desligado', async () => {
    const h = harness({ enabled: false });

    await expect(h.client.track(payload)).resolves.toBe('skipped');
    await expect(h.client.track(payload)).resolves.toBe('skipped');

    expect(h.fetchImpl).not.toHaveBeenCalled();
    expect(h.warnings.length).toBe(1);
  });

  it('não envia e avisa uma única vez quando falta a chave de escrita', async () => {
    const h = harness({ writeKey: '   ' });

    await expect(h.client.track(payload)).resolves.toBe('skipped');
    await expect(h.client.track(payload)).resolves.toBe('skipped');

    expect(h.fetchImpl).not.toHaveBeenCalled();
    expect(h.warnings.length).toBe(1);
  });
});

describe('D8b - configuração do Rítmo', () => {
  it('usa o padrão da rede interna e limpa barras finais', () => {
    expect(ritmoSettings({ ritmoEnabled: false, ritmoApiUrl: '', ritmoWriteKey: '' })).toEqual({
      enabled: false,
      apiUrl: RITMO_DEFAULT_API_URL,
      writeKey: '',
    });

    expect(ritmoSettings({ ritmoEnabled: true, ritmoApiUrl: 'http://ritmo:3004/api/v1/ritmo/', ritmoWriteKey: ' chave ' })).toEqual({
      enabled: true,
      apiUrl: 'http://ritmo:3004/api/v1/ritmo',
      writeKey: 'chave',
    });
  });
});
