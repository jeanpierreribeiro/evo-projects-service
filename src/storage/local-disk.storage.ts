import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { ValidationError } from '../errors/app-error.js';
import type { StorageGetResult, StorageProvider, StorageSaveResult } from './storage.interface.js';

export class LocalDiskStorageProvider implements StorageProvider {
  private readonly baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = path.resolve(
      baseDir || process.env.STORAGE_LOCAL_DIR || path.join(process.cwd(), 'storage', 'attachments'),
    );
  }

  private resolveSafePath(storageKey: string): string {
    if (!storageKey || typeof storageKey !== 'string') {
      throw new ValidationError('Chave de armazenamento inválida.');
    }
    // Normaliza separadores
    const normalized = storageKey.replace(/\\/g, '/');
    // Impede caminhos que tentam sair do diretório raiz
    if (normalized.includes('..') || normalized.startsWith('/') || normalized.startsWith('\\')) {
      throw new ValidationError('Tentativa de violação de caminho de armazenamento (Path Traversal).');
    }
    const fullPath = path.resolve(this.baseDir, normalized);
    if (!fullPath.startsWith(this.baseDir)) {
      throw new ValidationError('Caminho fora do limite de armazenamento configurado.');
    }
    return fullPath;
  }

  async save(storageKey: string, content: Buffer): Promise<StorageSaveResult> {
    const fullPath = this.resolveSafePath(storageKey);
    await fsp.mkdir(path.dirname(fullPath), { recursive: true });
    // Calcula hash SHA-256
    const hash = crypto.createHash('sha256').update(content).digest('hex');
    // Grava de forma atômica via arquivo temporário
    const tempPath = `${fullPath}.tmp.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
    await fsp.writeFile(tempPath, content);
    await fsp.rename(tempPath, fullPath);
    return { sizeBytes: content.length, hashSha256: hash };
  }

  async get(storageKey: string): Promise<StorageGetResult | null> {
    const fullPath = this.resolveSafePath(storageKey);
    try {
      const stats = await fsp.stat(fullPath);
      if (!stats.isFile()) return null;
      return { stream: fs.createReadStream(fullPath), sizeBytes: stats.size };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async delete(storageKey: string): Promise<boolean> {
    const fullPath = this.resolveSafePath(storageKey);
    try {
      await fsp.unlink(fullPath);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw err;
    }
  }

  async exists(storageKey: string): Promise<boolean> {
    const fullPath = this.resolveSafePath(storageKey);
    try {
      return (await fsp.stat(fullPath)).isFile();
    } catch {
      return false;
    }
  }
}
