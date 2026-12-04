import type { Readable } from 'stream';

export interface StorageSaveResult {
  sizeBytes: number;
  hashSha256: string;
}

export interface StorageGetResult {
  stream: Readable;
  sizeBytes: number;
}

/**
 * Contrato de armazenamento de anexos (E3.7-a).
 * Implementação padrão: disco local; S3/GCS podem ser injetados via setStorageProvider.
 */
export interface StorageProvider {
  save(storageKey: string, content: Buffer): Promise<StorageSaveResult>;
  get(storageKey: string): Promise<StorageGetResult | null>;
  delete(storageKey: string): Promise<boolean>;
  exists(storageKey: string): Promise<boolean>;
}
