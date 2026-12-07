import { RitmoSettings } from './config.js';
import { TrackEventPayload } from './events.js';

/**
 * Cliente HTTP do Rítmo (D8b), no molde do `Ritmo::Client` do CRM.
 *
 * - `authorization: Basic <RITMO_WRITE_KEY>` (se a chave já vier com `Basic `, usa como está);
 * - tempo limite de 5 s por requisição;
 * - erro de rede ou 5xx repete com espera crescente (1 s, 4 s, 16 s); 4xx não repete;
 * - desligado ou sem chave não envia nada e não falha (no máximo um aviso no log).
 *
 * Os logs não carregam PII: só o nome do evento e o resultado.
 */
export const DEFAULT_TIMEOUT_MS = 5000;
export const DEFAULT_RETRY_DELAYS_MS = [1000, 4000, 16000];

export interface RitmoLogger {
  warn(message: string): void;
  error(message: string): void;
}

export const defaultRitmoLogger: RitmoLogger = {
  warn: (message: string) => console.warn(`[Rítmo] ${message}`),
  error: (message: string) => console.error(`[Rítmo] ${message}`),
};

export interface RitmoHttpResponse {
  status: number;
}

export interface RitmoRequestInit {
  method: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
}

export type RitmoFetch = (url: string, init: RitmoRequestInit) => Promise<RitmoHttpResponse>;

/** `sent` enviado; `skipped` desligado/sem chave; `dropped` recusado (4xx); `failed` esgotou as tentativas. */
export type RitmoSendResult = 'sent' | 'skipped' | 'dropped' | 'failed';

export interface RitmoClientOptions {
  settings: RitmoSettings;
  fetchImpl?: RitmoFetch;
  logger?: RitmoLogger;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  retryDelaysMs?: number[];
}

type AttemptOutcome =
  | { outcome: 'sent' }
  | { outcome: 'drop'; reason: string }
  | { outcome: 'retry'; reason: string };

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class RitmoClient {
  private readonly settings: RitmoSettings;
  private readonly fetchImpl?: RitmoFetch;
  private readonly logger: RitmoLogger;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  private readonly retryDelaysMs: number[];
  private warnedDisabled = false;
  private warnedMissingKey = false;

  constructor(options: RitmoClientOptions) {
    this.settings = options.settings;
    this.fetchImpl = options.fetchImpl;
    this.logger = options.logger ?? defaultRitmoLogger;
    this.sleep = options.sleep ?? defaultSleep;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  }

  /** `true` quando há como enviar (ligado e com chave de escrita). */
  isEnabled(): boolean {
    return this.settings.enabled && this.settings.writeKey.trim().length > 0;
  }

  async track(payload: TrackEventPayload): Promise<RitmoSendResult> {
    if (!this.settings.enabled) {
      this.warnDisabledOnce('RITMO_ENABLED não está ligado; eventos de tarefa não serão enviados.');
      return 'skipped';
    }
    if (this.settings.writeKey.trim().length === 0) {
      this.warnMissingKeyOnce('RITMO_WRITE_KEY ausente; eventos de tarefa não serão enviados.');
      return 'skipped';
    }

    return this.send('public/apps/track', payload);
  }

  private async send(path: string, payload: TrackEventPayload): Promise<RitmoSendResult> {
    const url = `${this.settings.apiUrl}/${path}`;
    const body = JSON.stringify(payload);
    const headers = {
      authorization: this.authorizationHeader(),
      'content-type': 'application/json',
    };

    // 1 tentativa + uma repetição por espera configurada
    for (let attempt = 0; attempt <= this.retryDelaysMs.length; attempt++) {
      if (attempt > 0) {
        await this.sleep(this.retryDelaysMs[attempt - 1]);
      }

      const result = await this.attempt(url, body, headers);
      if (result.outcome === 'sent') return 'sent';

      if (result.outcome === 'drop') {
        this.logger.error(`evento ${payload.event} descartado (${result.reason}).`);
        return 'dropped';
      }

      const isLastAttempt = attempt === this.retryDelaysMs.length;
      if (isLastAttempt) {
        this.logger.error(`evento ${payload.event} não enviado após ${attempt + 1} tentativas (${result.reason}).`);
        return 'failed';
      }
      this.logger.warn(`evento ${payload.event} falhou (${result.reason}); nova tentativa em ${this.retryDelaysMs[attempt]} ms.`);
    }

    return 'failed';
  }

  private async attempt(url: string, body: string, headers: Record<string, string>): Promise<AttemptOutcome> {
    const fetchImpl = this.fetchImpl ?? (globalThis.fetch as unknown as RitmoFetch | undefined);
    if (!fetchImpl) {
      return { outcome: 'drop', reason: 'fetch indisponível neste runtime' };
    }

    let response: RitmoHttpResponse;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers,
        body,
        signal: this.timeoutSignal(),
      });
    } catch (error: any) {
      const reason = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'tempo limite excedido' : 'erro de rede';
      return { outcome: 'retry', reason };
    }

    const status = response?.status ?? 0;
    if (status >= 200 && status < 300) return { outcome: 'sent' };
    if (status >= 400 && status < 500) return { outcome: 'drop', reason: `HTTP ${status}` };
    return { outcome: 'retry', reason: `HTTP ${status}` };
  }

  private authorizationHeader(): string {
    return /^basic\s+/i.test(this.settings.writeKey) ? this.settings.writeKey : `Basic ${this.settings.writeKey}`;
  }

  private timeoutSignal(): AbortSignal | undefined {
    return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(this.timeoutMs)
      : undefined;
  }

  private warnDisabledOnce(message: string) {
    if (this.warnedDisabled) return;
    this.warnedDisabled = true;
    this.logger.warn(message);
  }

  private warnMissingKeyOnce(message: string) {
    if (this.warnedMissingKey) return;
    this.warnedMissingKey = true;
    this.logger.warn(message);
  }
}
