// MSGR-11.294-DESKTOP (TEST BUILD ONLY): the bench store's key wrap, split out of seed.mjs so the TIMED startup child (test/perf/startup.mjs) can import it without loading the
// sync / provisioning / attachments test harness that seed.mjs pulls in (phone.mjs reads vector files at top level), which ran inside the spawn-to-visible window the launcher times.
// Its only import is node:crypto. seed.mjs re-exports it, so every other importer is unchanged.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/** The wrap the bench's seeded store uses: AES-256-GCM under a fixed bench key (a test fixture, never an OS keychain). */
export function perfSecretStore() {
  const osKey = createHash('sha256').update('msgr-perf-bench-store-wrap/1').digest();
  return {
    availability: async () => 'available',
    async wrapKey(key) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', osKey, iv); const body = Buffer.concat([c.update(key.toString('hex'), 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), body]); },
    async unwrapKey(blob) { const d = createDecipheriv('aes-256-gcm', osKey, blob.subarray(0, 12)); d.setAuthTag(blob.subarray(12, 28)); return Buffer.from(Buffer.concat([d.update(blob.subarray(28)), d.final()]).toString('utf8'), 'hex'); },
  };
}
