import { createHash } from 'node:crypto';

/**
 * UUID v5 (SHA-1) determinístico a partir de uma semente textual.
 *
 * É o `messageId` que o Rítmo usa como chave de idempotência: a mesma semente
 * gera sempre o mesmo id, então um reenvio (repetição após 5xx, evento
 * republicado) não duplica o evento. Mesmo desenho do `Ritmo::EventId` do CRM.
 */
const UUID_NAMESPACE = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';

export function uuidV5(seed: string): string {
  const namespaceBytes = Buffer.from(UUID_NAMESPACE.replace(/-/g, ''), 'hex');
  const bytes = createHash('sha1').update(namespaceBytes).update(String(seed), 'utf8').digest().subarray(0, 16);

  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = bytes.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-');
}
