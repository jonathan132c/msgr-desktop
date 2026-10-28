import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface DiagnosticsCipher {
  encrypt(text: string): string;
  decrypt(text: string): string;
}
export interface DiagnosticsKeyProvider {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  getSelectedStorageBackend?(): string;
  encryptStringAsync(text: string): Promise<Buffer>;
  decryptStringAsync(bytes: Buffer): Promise<{ result: string }>;
}
export const diagnosticsKeyFile = 'diagnostics-key.bin';
const prefix = 'msgr-diagnostics-v1:';

export function syncDiagnosticsDirectory(dir: string): void {
  let fd: number | undefined;
  try { fd = openSync(dir, 'r'); fsyncSync(fd); } catch (error) {
    if (process.platform !== 'win32'
      && !['EINVAL', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  } finally { if (fd !== undefined) closeSync(fd); }
}

/** Native authenticated encryption permits synchronous crash writes after OS-backed key initialization. */
export function diagnosticsCipher(key: Buffer): DiagnosticsCipher {
  if (key.length !== 32) throw new Error('diagnostics encryption unavailable');
  return Object.freeze({
    encrypt(text: string): string {
      const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce);
      const bytes = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return prefix + Buffer.concat([nonce, cipher.getAuthTag(), bytes]).toString('base64');
    },
    decrypt(text: string): string {
      if (!text.startsWith(prefix)) throw new Error('unencrypted diagnostics refused');
      const bytes = Buffer.from(text.slice(prefix.length).trim(), 'base64');
      if (bytes.length < 28) throw new Error('invalid encrypted diagnostics');
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
    },
  });
}

/** The only persisted key is wrapped by the OS. Never accept Linux's plaintext-equivalent backend. */
export async function openDiagnosticsCipher(dir: string, provider: DiagnosticsKeyProvider,
  platform: string = process.platform): Promise<DiagnosticsCipher> {
  if (await provider.isAsyncEncryptionAvailable() !== true
    || (platform === 'linux' && ['basic_text', 'unknown'].includes(provider.getSelectedStorageBackend?.() ?? 'unknown'))) {
    throw new Error('diagnostics encryption unavailable');
  }
  const file = join(dir, diagnosticsKeyFile);
  let key: Buffer;
  if (existsSync(file)) {
    const { result } = await provider.decryptStringAsync(readFileSync(file));
    if (!/^[a-f0-9]{64}$/.test(result)) throw new Error('invalid diagnostics key');
    key = Buffer.from(result, 'hex');
  } else {
    key = randomBytes(32);
    const wrapped = await provider.encryptStringAsync(key.toString('hex'));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = file + '.' + randomBytes(8).toString('hex') + '.tmp';
    const fd = openSync(temp, 'wx', 0o600);
    try { writeFileSync(fd, wrapped); fsyncSync(fd); } finally { closeSync(fd); }
    try { linkSync(temp, file); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      // Another process initialized this profile first. Use its durable key, never overwrite it.
      const { result } = await provider.decryptStringAsync(readFileSync(file));
      if (!/^[a-f0-9]{64}$/.test(result)) throw new Error('invalid diagnostics key');
      key = Buffer.from(result, 'hex');
    } finally { rmSync(temp, { force: true }); }
    syncDiagnosticsDirectory(dir);
  }
  return diagnosticsCipher(key);
}
