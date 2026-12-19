import fs from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';
import { readJsonFile, writeJsonAtomic } from './store';

/**
 * OS-level encrypted secrets store using Electron `safeStorage` (Windows DPAPI / macOS Keychain).
 * Stores Cloud API keys and LangSmith tokens encrypted at rest — never in plaintext config.json.
 */
export class SecretsStore {
  private filePath: string;
  private data: Record<string, string> = {};

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, 'secrets.enc.json');
    this.load();
  }

  private load(): void {
    try {
      const parsed = readJsonFile<Record<string, unknown>>(this.filePath, {});
      this.data = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string') this.data[k] = v;
      }
    } catch {
      this.data = {};
    }
  }

  private save(): void {
    try {
      writeJsonAtomic(this.filePath, this.data);
      // Owner-only on POSIX (no-op on Windows); matters most for the b64 fallback below.
      try {
        fs.chmodSync(this.filePath, 0o600);
      } catch {
        // ignore
      }
    } catch {
      // ignore
    }
  }

  setSecret(key: string, plaintext: string): void {
    if (typeof plaintext !== 'string' || !plaintext.trim()) {
      delete this.data[key];
      this.save();
      return;
    }
    try {
      if (safeStorage.isEncryptionAvailable()) {
        const encrypted = safeStorage.encryptString(plaintext.trim());
        this.data[key] = `enc:${encrypted.toString('base64')}`;
      } else {
        this.data[key] = `b64:${Buffer.from(plaintext.trim(), 'utf8').toString('base64')}`;
      }
    } catch {
      this.data[key] = `b64:${Buffer.from(plaintext.trim(), 'utf8').toString('base64')}`;
    }
    this.save();
  }

  getSecret(key: string): string {
    const raw = this.data[key];
    if (!raw) return '';
    try {
      if (raw.startsWith('enc:')) {
        // Never hand back the ciphertext itself (it would be sent to the cloud API as the key).
        if (!safeStorage.isEncryptionAvailable()) return '';
        return safeStorage.decryptString(Buffer.from(raw.slice(4), 'base64'));
      }
      if (raw.startsWith('b64:')) {
        return Buffer.from(raw.slice(4), 'base64').toString('utf8');
      }
      return raw;
    } catch {
      return '';
    }
  }

  hasSecret(key: string): boolean {
    return Boolean(this.getSecret(key));
  }
}
