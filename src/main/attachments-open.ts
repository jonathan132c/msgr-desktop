import { openChunks, openedLength, sealedDigest, yieldTurn } from './attachments-codec.js';
import type { StoredFile } from './attachments.js';

/**
 * attachments.ts's two pure opening helpers (MSGR-14.10-DESKTOP, MSGR-11.83-DESKTOP), moved here UNCHANGED for the source size gate when
 * MSGR-23.21-DESKTOP added uploadStory; attachments.ts is their only importer. Nothing here touches the store, the network or a log.
 */

/** The digest, then every chunk opened (and zeroed) one at a time, yielding between steps (attachments-codec.ts); true when it opens to exactly `file.size` bytes. */
export async function verifies(sealed: Buffer, file: StoredFile): Promise<boolean> {
  if (!(await sealedDigest(sealed)).equals(Buffer.from(file.digest, 'base64'))) return false;
  const key = Buffer.from(file.key, 'base64'), nonce = Buffer.from(file.nonce, 'base64');
  try { return (await openedLength(key, nonce, sealed)) === file.size; } finally { key.fill(0); nonce.fill(0); }
}
/**
 * A stored file's whole plaintext, opened chunk by chunk, yielding between chunks (a 100 MiB Save never holds the main
 * process for the whole file); each opened chunk is copied into ONE buffer of the declared size and zeroed at once, so the
 * plaintext is held once, not twice. Throws (that buffer zeroed) unless it opens to exactly `file.size` bytes.
 * MSGR-11.83-DESKTOP: `admit` sees the FIRST opened chunk before the buffer is allocated; false = null, nothing more opened
 * (the thumbnail's signature check reads the very chunk this open uses, so no chunk is opened twice).
 */
export async function openWhole(sealed: Buffer, file: StoredFile, signal?: AbortSignal): Promise<Buffer>;
export async function openWhole(sealed: Buffer, file: StoredFile, signal: AbortSignal | undefined, admit: (first: Buffer) => boolean): Promise<Buffer | null>;
export async function openWhole(sealed: Buffer, file: StoredFile, signal?: AbortSignal, admit?: (first: Buffer) => boolean): Promise<Buffer | null> {
  signal?.throwIfAborted();
  const key = Buffer.from(file.key, 'base64'), nonce = Buffer.from(file.nonce, 'base64');
  let at = 0, plain: Buffer | null = null;
  const erase = () => { plain?.fill(0); key.fill(0); nonce.fill(0); };
  signal?.addEventListener('abort', erase, { once: true });
  try {
    for (const part of openChunks(key, nonce, sealed)) {
      if (signal?.aborted) { part.fill(0); throw new Error('attachment refused'); }
      if (plain === null) {
        if (admit && !admit(part)) { part.fill(0); return null; }
        plain = Buffer.alloc(file.size);
      }
      const fits = at + part.length <= plain.length;
      if (fits) part.copy(plain, at);
      at += part.length; part.fill(0);
      if (!fits) throw new Error('attachment unreadable');
      await yieldTurn();
      signal?.throwIfAborted();
    }
    if (signal?.aborted || plain === null || at !== plain.length) throw new Error('attachment unreadable');
  } catch (error) { plain?.fill(0); throw error; } finally { key.fill(0); nonce.fill(0); signal?.removeEventListener('abort', erase); }
  return plain;
}
