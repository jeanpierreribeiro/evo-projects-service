import { config } from '../config/env.js';

export interface CardEnteredTriggerPayload {
  targetType: 'PROJECT_COLUMN';
  eventKey: string;
  containerId: string; // projectId
  slotId: string; // columnId
  cardType: 'project_task';
  cardId: string;
  cardCode?: string;
  actorUserId?: string;
  actorName?: string;
}

export interface NotifyHelperDeps {
  helpersUrl?: string;
  internalToken?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface NotifyHelperResult {
  sent: boolean;
  skipped?: boolean;
  status?: number;
}

/**
 * Avisa o serviço Ajudantes de que um card entrou numa coluna/etapa.
 * Nunca lança exceção: falha de rede, timeout ou HTTP != 2xx apenas registram
 * um aviso sanitizado (sem token nem corpo da resposta).
 */
export async function notifyHelperCardEntered(
  payload: CardEnteredTriggerPayload,
  deps?: NotifyHelperDeps
): Promise<NotifyHelperResult> {
  const helpersUrl = (deps?.helpersUrl ?? config.helpers.url)?.trim();
  const internalToken = (deps?.internalToken ?? config.helpers.internalToken)?.trim();

  if (!helpersUrl || !internalToken) {
    return { sent: false, skipped: true };
  }

  const fetchImpl = deps?.fetchImpl ?? fetch;
  const url = `${helpersUrl.replace(/\/+$/, '')}/api/v1/helpers/internal/triggers/card-entered`;

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Service-Token': internalToken,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(deps?.timeoutMs ?? 3000),
    });

    if (response.ok) {
      return { sent: true, status: response.status };
    }

    console.warn(
      `[Ajudantes] Gatilho de card recusado (HTTP ${response.status}) para ${url} [eventKey=${payload.eventKey}]`
    );
    return { sent: false, status: response.status };
  } catch (err) {
    const reason = err instanceof Error ? err.name : 'erro desconhecido';
    console.warn(
      `[Ajudantes] Falha ao enviar gatilho de card para ${url} [eventKey=${payload.eventKey}]: ${reason}`
    );
    return { sent: false };
  }
}
