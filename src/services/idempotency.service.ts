import crypto from 'node:crypto';
import prisma from '../db/prisma.js';
import { ConflictError } from '../errors/app-error.js';
import { withTransaction } from '../db/tx.js';
import type { Prisma } from '@prisma/client';

export interface IdempotencyOptions<T> {
  /** Transforma apenas o resultado persistido; a primeira resposta mantém o valor completo. */
  redact?: (response: T) => unknown;
  /** Corpo usado por versões antigas que não incluíam o alvo no hash. */
  legacyRequestBody?: unknown;
  /** Confirma o alvo consultando dados confiáveis antes de aceitar um replay legado. */
  validateLegacyReplay?: (response: T) => Promise<boolean>;
}

/**
 * Serviço de Idempotência Centralizado (E2.2-b / E3.5-d / T20).
 * Garante que requisições repetidas e comandos de retentativa (API, agentes, MCP)
 * não causem mutações duplicadas.
 * Retenção padrão: 72 horas documentada.
 */
export class IdempotencyService {
  public static readonly RETENTION_HOURS = 72;

  /**
   * Constrói a chave canônica com escopo por ator, workspace e operação (E3.5-d).
   */
  static buildScopeKey(actorId: string, workspaceId: string, operation: string, clientKey?: string): string {
    const key = clientKey ? clientKey.trim() : 'default';
    return `${actorId}:${workspaceId}:${operation}:${key}`;
  }

  /**
   * Executa uma operação com garantia de idempotência sob concorrência.
   * Se a chave já existir com o mesmo hash de requisição:
   *   - Retorna o resultado salvo (fromCache: true) sem reexecutar.
   * Se a chave já existir com hash diferente:
   *   - Lança 409 Conflict (IDEMPOTENCY_PAYLOAD_MISMATCH).
   * Retentativas concorrentes são serializadas por chave usando trava transacional.
   */
  static async runIdempotent<T>(
    scopeKey: string,
    requestBody: any,
    operation: (tx: Prisma.TransactionClient) => Promise<{ statusCode: number; result: T }>,
    options: IdempotencyOptions<T> = {}
  ): Promise<{ statusCode: number; result: T; fromCache: boolean }> {
    const requestHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(requestBody || {}))
      .digest('hex');
    const legacyRequestHash = options.legacyRequestBody === undefined ? undefined : crypto
      .createHash('sha256')
      .update(JSON.stringify(options.legacyRequestBody || {}))
      .digest('hex');

    const matches = async (record: { requestHash: string; responseJson: unknown }) => {
      if (record.requestHash === requestHash) return true;
      if (!legacyRequestHash || record.requestHash !== legacyRequestHash || !options.validateLegacyReplay) return false;
      return options.validateLegacyReplay(record.responseJson as T);
    };

    // 1. Verificação rápida prévia fora de transação
    const quickCheck = await prisma.idempotencyRecord.findUnique({
      where: { scopeKey },
    });

    if (quickCheck && quickCheck.expiresAt > new Date()) {
      if (!(await matches(quickCheck))) {
        throw new ConflictError(
          'A mesma Idempotency-Key foi enviada anteriormente com um corpo de requisição diferente.',
          'IDEMPOTENCY_PAYLOAD_MISMATCH'
        );
      }

      return {
        statusCode: quickCheck.statusCode,
        result: quickCheck.responseJson as T,
        fromCache: true,
      };
    }

    // 2. Executa a operação protegida por serialização transacional (E3.5-d / T20)
    return await withTransaction(async (tx) => {
      // Bloqueio de chave contra concorrência
      if (typeof (tx as any).$executeRawUnsafe === 'function') {
        await tx.$executeRawUnsafe(
          'SELECT pg_advisory_xact_lock(hashtext($1))',
          scopeKey
        );
      }

      // Re-verifica se outra requisição concorrente acabou de salvar o resultado
      const existingInTx = await tx.idempotencyRecord.findUnique({
        where: { scopeKey },
      });

      if (existingInTx && existingInTx.expiresAt > new Date()) {
        if (!(await matches(existingInTx))) {
          throw new ConflictError(
            'A mesma Idempotency-Key foi enviada anteriormente com um corpo de requisição diferente.',
            'IDEMPOTENCY_PAYLOAD_MISMATCH'
          );
        }

        return {
          statusCode: existingInTx.statusCode,
          result: existingInTx.responseJson as T,
          fromCache: true,
        };
      }

      if (existingInTx) {
        await tx.idempotencyRecord.delete({ where: { scopeKey } });
      }

      // 3. Executa a operação real
      const { statusCode, result } = await operation(tx);

      // 4. Salva o resultado no banco com retenção de 72h
      const expiresAt = new Date(Date.now() + IdempotencyService.RETENTION_HOURS * 60 * 60 * 1000);

      await tx.idempotencyRecord.upsert({
        where: { scopeKey },
        update: {
          requestHash,
          statusCode,
          responseJson: (options.redact ? options.redact(result) : result) as any,
          expiresAt,
        },
        create: {
          scopeKey,
          requestHash,
          statusCode,
          responseJson: (options.redact ? options.redact(result) : result) as any,
          expiresAt,
        },
      });

      return { statusCode, result, fromCache: false };
    });
  }
}
