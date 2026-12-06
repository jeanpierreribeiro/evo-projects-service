import { LocalDiskStorageProvider } from './local-disk.storage.js';
import type { StorageProvider } from './storage.interface.js';

let activeStorageProvider: StorageProvider = new LocalDiskStorageProvider();

/**
 * Obtém a instância ativa do provedor de armazenamento (E3.7-a).
 * - Em nó único: volume persistente comum a réplicas.
 * - Em múltiplos nós: interface pronta para injeção de S3/GCS.
 */
export function getStorageProvider(): StorageProvider {
  return activeStorageProvider;
}

export function setStorageProvider(provider: StorageProvider): void {
  activeStorageProvider = provider;
}

export * from './storage.interface.js';
export * from './local-disk.storage.js';
