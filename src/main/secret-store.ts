/**
 * OS secret store seam for the encrypted device store (MSGR-12.4-DESKTOP). The database key never touches disk in
 * the clear: it is only ever persisted as a blob wrapped by the OS secret store (macOS Keychain, Windows DPAPI,
 * Linux Secret Service/KWallet, via Electron's async safeStorage API). Pure and injectable so plain-node tests run
 * without Electron; main.ts passes the real safeStorage. Fail closed: anything but a real OS-backed store is
 * 'unavailable', including Linux's 'basic_text' backend, whose hardcoded-password encryption would be a file-key
 * fallback. Nothing here logs, and errors carry no detail.
 */
export type SecretStoreAvailability = 'available' | 'locked' | 'missing' | 'unavailable';
export interface SecretStore {
  availability(): Promise<SecretStoreAvailability>;
  /** Wraps a raw 256-bit database key with the OS secret store; rejects when it cannot. */
  wrapKey(key: Buffer): Promise<Buffer>;
  /** Unwraps a blob produced by wrapKey(); rejects when the store is locked, denies access or the blob is foreign. */
  unwrapKey(blob: Buffer): Promise<Buffer>;
}
/** The subset of Electron's safeStorage this adapter uses (the non-deprecated async API). */
export interface SafeStorageLike {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  getSelectedStorageBackend?(): string;
  encryptStringAsync(plainText: string): Promise<Buffer>;
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string }>;
}

/** Linux backends that are NOT an OS secret store: plaintext-equivalent obfuscation, or not yet determined. */
const refusedLinuxBackends = new Set(['basic_text', 'unknown']);
const refused = () => new Error('secret store refused');

export function electronSecretStore(safeStorage: SafeStorageLike, platform: string = process.platform): SecretStore {
  const availability = async (): Promise<SecretStoreAvailability> => {
    try {
      // Initializes the async encryptor first, so the Linux backend below is the one actually selected.
      if (await safeStorage.isAsyncEncryptionAvailable() !== true) return 'unavailable';
      if (platform === 'linux' && refusedLinuxBackends.has(safeStorage.getSelectedStorageBackend?.() ?? 'unknown')) return 'unavailable';
      return 'available';
    } catch { return 'unavailable'; }
  };
  return Object.freeze({
    availability,
    async wrapKey(key: Buffer): Promise<Buffer> {
      if (await availability() !== 'available' || key.length !== 32) throw refused();
      try { return await safeStorage.encryptStringAsync(key.toString('hex')); } catch { throw refused(); }
    },
    async unwrapKey(blob: Buffer): Promise<Buffer> {
      if (await availability() !== 'available') throw refused();
      let hex: unknown;
      try { hex = (await safeStorage.decryptStringAsync(blob)).result; } catch { throw refused(); }
      if (typeof hex !== 'string' || !/^[0-9a-f]{64}$/.test(hex)) throw refused();
      return Buffer.from(hex, 'hex');
    },
  });
}
