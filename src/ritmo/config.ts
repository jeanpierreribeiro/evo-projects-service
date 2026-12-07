import { config } from '../config/env.js';

/**
 * Endereço interno do Rítmo na stack (mesmo valor padrão usado pelo CRM).
 */
export const RITMO_DEFAULT_API_URL = 'http://evo-ritmo:3004/api/v1/ritmo';

export interface RitmoSettings {
  enabled: boolean;
  apiUrl: string;
  writeKey: string;
}

export interface RitmoSettingsSource {
  ritmoEnabled: boolean;
  ritmoApiUrl: string;
  ritmoWriteKey: string;
}

/**
 * Configuração efetiva do cliente do Rítmo (D8b).
 *
 * Sem `RITMO_ENABLED=true` ou sem `RITMO_WRITE_KEY` o serviço não envia nada e
 * não falha. Aceita uma fonte alternativa para os testes, sem depender do ambiente.
 */
export function ritmoSettings(source: RitmoSettingsSource = config): RitmoSettings {
  return {
    enabled: source.ritmoEnabled === true,
    apiUrl: (source.ritmoApiUrl || RITMO_DEFAULT_API_URL).trim().replace(/\/+$/, '') || RITMO_DEFAULT_API_URL,
    writeKey: (source.ritmoWriteKey || '').trim(),
  };
}
