import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { consentSchemaVersion, type DiagnosticsConsent } from './diagnostics.js';
import type { DiagnosticsCipher } from './diagnostics-crypto.js';
import { syncDiagnosticsDirectory } from './diagnostics-crypto.js';

/**
 * Crash-collection consent persistence (MSGR-16.15-DESKTOP): one boolean preference in the app's userData directory,
 * read synchronously at startup so the crash-collection decision covers every process of the launch.
 * It fails CLOSED: a missing, unreadable, corrupt or off-schema file loads as opted out, never as opted in.
 * Consent and redacted crash records are authenticated ciphertext; the key is OS-wrapped.
 * The local crash store holds one encrypted crashRecord() per line, never uploaded.
 */
export const consentFileName = 'diagnostics-consent.json';
export const crashDirName = 'crash-reports';
export const crashFileName = 'crashes.jsonl';
export const quarantineFileName = 'crashes.jsonl.quarantine';
/** The crash store stops growing at this size, so a crash loop cannot fill the disk. */
export const crashStoreMaxBytes = 256 * 1024;

/**
 * Append one single-line crash record (owner-only permissions); anything else is refused. A record that would push
 * the store past crashStoreMaxBytes is dropped BEFORE the store is read, so a full store costs one stat per crash.
 */
export function appendCrashRecord(dir: string, line: string, cipher: DiagnosticsCipher): void {
  if (typeof line !== 'string' || line.length === 0 || /[\r\n]/.test(line)) throw new Error('invalid crash record');
  const sealed = cipher.encrypt(line);
  const crashDir = join(dir, crashDirName), file = join(crashDir, crashFileName);
  if (existsSync(join(crashDir, quarantineFileName))) throw new Error('diagnostics recovery required');
  let size = 0;
  try { size = statSync(file).size; } catch { /* first record */ }
  if (size + Buffer.byteLength(sealed) + 1 > crashStoreMaxBytes) return;
  if (existsSync(file)) {
    // A migration must finish before append. Authenticate all existing lines, not just the last.
    for (const record of readFileSync(file, 'utf8').split('\n').filter(Boolean)) cipher.decrypt(record);
  }
  mkdirSync(crashDir, { recursive: true, mode: 0o700 });
  appendFileSync(file, sealed + '\n', { mode: 0o600 });
}

/** Exactly {schemaVersion: 1, optIn: boolean}; anything else is opted out. */
export function parseConsent(text: unknown): DiagnosticsConsent {
  if (typeof text !== 'string') return { optIn: false };
  let value: unknown;
  try { value = JSON.parse(text); } catch { return { optIn: false }; }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { optIn: false };
  const keys = Object.keys(value).sort(), record = value as Record<string, unknown>;
  const valid = keys.length === 2 && keys[0] === 'optIn' && keys[1] === 'schemaVersion'
    && record.schemaVersion === consentSchemaVersion && typeof record.optIn === 'boolean';
  return { optIn: valid && record.optIn === true };
}
export function serializeConsent(consent: unknown): string {
  const optIn: unknown = typeof consent === 'object' && consent !== null ? (consent as { optIn?: unknown }).optIn : undefined;
  if (typeof optIn !== 'boolean') throw new Error('invalid consent');
  return JSON.stringify({ schemaVersion: consentSchemaVersion, optIn }) + '\n';
}
export function loadConsent(dir: string, cipher: DiagnosticsCipher): DiagnosticsConsent {
  try { return parseConsent(cipher.decrypt(readFileSync(join(dir, consentFileName), 'utf8'))); } catch { return { optIn: false }; }
}
/** Atomic save: write + fsync a temp file, then rename over the record, so a crash never leaves a half-written file. */
export function saveConsent(dir: string, consent: DiagnosticsConsent, cipher: DiagnosticsCipher): void {
  const text = cipher.encrypt(serializeConsent(consent)) + '\n';
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `${consentFileName}.${process.pid}.tmp`);
  try {
    const fd = openSync(temp, 'w', 0o600);
    try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temp, join(dir, consentFileName));
    syncDiagnosticsDirectory(dir);
  } catch (error) { rmSync(temp, { force: true }); throw error; }
}

/** Upgrade legacy plaintext atomically. Old plaintext consent cannot authorize an opt-in. */
export function migrateDiagnostics(dir: string, cipher: DiagnosticsCipher): void {
  const crashDir = join(dir, crashDirName), file = join(crashDir, crashFileName);
  const quarantine = join(crashDir, quarantineFileName);
  if (existsSync(quarantine)) {
    saveConsent(dir, { optIn: false }, cipher);
    throw new Error('diagnostics recovery required');
  }
  const consent = join(dir, consentFileName);
  if (existsSync(consent)) {
    const text = readFileSync(consent, 'utf8');
    if (!text.startsWith('msgr-diagnostics-v1:')) saveConsent(dir, { optIn: false }, cipher);
  }
  if (!existsSync(file)) return;
  const original = readFileSync(file);
  let sealed: string[];
  try {
    const text = original.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(original)) throw new Error('invalid legacy encoding');
    sealed = text.split('\n').filter(Boolean).map((line) => {
      if (line.startsWith('msgr-diagnostics-v1:')) { cipher.decrypt(line); return line; }
      const record: unknown = JSON.parse(line);
      if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('invalid legacy diagnostics');
      return cipher.encrypt(line);
    });
  } catch {
    // Preserve complete bytes, including invalid UTF-8, before removing a malformed plaintext file.
    const temp = quarantine + '.' + process.pid + '.tmp';
    try {
      const fd = openSync(temp, 'w', 0o600);
      try { writeFileSync(fd, cipher.encrypt(original.toString('base64')) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temp, quarantine);
      syncDiagnosticsDirectory(crashDir);
      rmSync(file);
      syncDiagnosticsDirectory(crashDir);
      saveConsent(dir, { optIn: false }, cipher);
    } catch (error) { rmSync(temp, { force: true }); throw error; }
    throw new Error('diagnostics recovery required');
  }
  const temp = file + '.' + process.pid + '.tmp';
  try {
    const fd = openSync(temp, 'w', 0o600);
    try { writeFileSync(fd, sealed.join('\n') + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temp, file);
    syncDiagnosticsDirectory(crashDir);
  } catch (error) { rmSync(temp, { force: true }); throw error; }
}
