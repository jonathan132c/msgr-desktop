// Controlled prekey fixtures for MSGR-12.5-DESKTOP. NO fake keys: the generator is the PRODUCTION native libsignal
// generator (dist/main/link-native.js prekeyNative) for a real identity key pair, wrapped only to count calls, collect
// every generated record (so a test can extract the real private halves natively and scan for them) and inject a
// controlled corruption or failure. The publisher is a controlled stand-in for msgr-server: every body it receives is
// parsed by the counterpart transcription of the server's PUT /v1/keys contract (prekeys/server-parse.mjs), it keeps
// the server's state semantics (signed + last-resort replaced per upload, one-time pools appended up to 100, a pop
// per bundle fetch) and reports GET /v1/keys/count from that state. At call time it can re-open the store from disk,
// so a test proves the private records were persisted (encrypted) BEFORE publication was attempted.
import { IdentityKeyPair, KyberPreKeyRecord, PreKeyRecord, SignedPreKeyRecord } from '@signalapp/libsignal-client';
import { prekeyNative } from '../../dist/main/link-native.js';
import { ONE_TIME_POOL_CAP, serverParse } from './prekeys/server-parse.mjs';

export const sizes = Object.freeze({ ecPublic: 33, signature: 64, kemSerialized: 1569, kemWire: 1568 });
export const newIdentity = () => Buffer.from(IdentityKeyPair.generate().serialize());

/** The production native generator for `identity`, with spies, a corruption hook and a failure hook. */
export function spiedNativeGenerator(identity = newIdentity()) {
  const base = prekeyNative(identity);
  if (!base) throw new Error('identity refused');
  const spy = { signed: 0, oneTime: 0, pq: 0, keys: [], corrupt: null, fail: null };
  const out = (kind, keys) => {
    for (const k of keys) spy.keys.push({ kind, record: Buffer.from(k.record) });
    return spy.corrupt ? keys.map((k, i) => (i === 0 ? spy.corrupt(kind, k) : k)) : keys;
  };
  const failing = (kind) => { if (spy.fail === kind || spy.fail === 'any') throw new Error('native failure'); };
  const generator = Object.freeze({
    identityKey: () => base.identityKey(),
    async generateSignedPrekey(id, ts) { spy.signed++; failing('signed'); return out('signed', [await base.generateSignedPrekey(id, ts)])[0]; },
    async generateOneTimePrekeys(ids) { spy.oneTime++; failing('oneTime'); return out('oneTime', await base.generateOneTimePrekeys(ids)); },
    async generatePqPrekeys(ids, ts) { spy.pq++; failing('pq'); return out('pq', await base.generatePqPrekeys(ids, ts)); },
    verify: (kind, key) => base.verify(kind, key),
  });
  return { generator, spy, identity, identityKey: Buffer.from(base.identityKey()) };
}

/** The real private halves inside the collected records, extracted natively (EC private keys, Kyber secret keys). */
export function privateHalves(keys) {
  return keys.map(({ kind, record }) => {
    if (kind === 'oneTime') return Buffer.from(PreKeyRecord.deserialize(new Uint8Array(record)).privateKey().serialize());
    if (kind === 'signed') return Buffer.from(SignedPreKeyRecord.deserialize(new Uint8Array(record)).privateKey().serialize());
    return Buffer.from(KyberPreKeyRecord.deserialize(new Uint8Array(record)).secretKey().serialize());
  });
}
/** Every encoding a private half could leak in: raw bytes, hex and base64. */
export const privateNeedles = (halves) => halves.flatMap((k) => [k, k.toString('hex'), k.toString('base64')]);

/**
 * A controlled msgr-server for one device. mode: 'ok' | 'fail-once' | 'fail-always' | 'throw-once' | 'reject-400'.
 * countsMode: 'ok' | 'throw' | 'malformed'. consume(pool, n) pops n keys like n bundle fetches would.
 */
export function controlledServer({ mode = 'ok', countsMode = 'ok', observe } = {}) {
  const pools = { oneTime: new Map(), pqOneTime: new Map() };
  const spy = { mode, countsMode, uploads: [], verdicts: [], observations: [], failures: 0, countCalls: 0, current: null };
  const publisher = {
    async counts() {
      spy.countCalls++;
      if (spy.countsMode === 'throw') throw new Error('socket hang up');
      if (spy.countsMode === 'malformed') return { oneTime: -1, pqOneTime: 'x' };
      return { oneTime: pools.oneTime.size, pqOneTime: pools.pqOneTime.size };
    },
    async publish(body) {
      const text = JSON.stringify(body);
      spy.uploads.push(JSON.parse(text));
      if (observe) spy.observations.push(await observe(body));
      const verdict = serverParse(text);
      spy.verdicts.push(verdict.status);
      if (spy.mode === 'reject-400' || verdict.status !== 204) return { ok: false };
      if (spy.mode === 'fail-always' || ((spy.mode === 'fail-once' || spy.mode === 'throw-once') && spy.failures === 0)) {
        spy.failures++;
        if (spy.mode === 'throw-once') throw new Error('socket hang up');
        return { ok: false };
      }
      const { upload } = verdict;
      for (const [pool, keys] of [['oneTime', upload.oneTimePreKeys], ['pqOneTime', upload.pqOneTimePreKeys]]) {
        const kept = [...pools[pool].keys()].filter((id) => !keys.some((k) => k.keyId === id)).length;
        if (kept + keys.length > ONE_TIME_POOL_CAP) return { ok: false };
      }
      for (const k of upload.oneTimePreKeys) pools.oneTime.set(k.keyId, k);
      for (const k of upload.pqOneTimePreKeys) pools.pqOneTime.set(k.keyId, k);
      spy.current = { identityKey: upload.identityKey, signedPreKey: upload.signedPreKey, pqLastResortPreKey: upload.pqLastResortPreKey };
      return { ok: true };
    },
  };
  const consume = (pool, n) => { for (const id of [...pools[pool].keys()].slice(0, n)) pools[pool].delete(id); };
  return { publisher, spy, pools, consume };
}
