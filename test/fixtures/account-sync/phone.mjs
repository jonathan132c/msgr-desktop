// TEST BUILD ONLY (MSGR-12.11-DESKTOP): the phone's side of msgr-linked-account-state-v1. The RETAINED producer bytes are
// fixtures/account-sync/ios-vectors.json (MSGR-7.5-IOS Tests/Fixtures/linked-account-state-vectors.json verbatim, pinned there
// by AccountStateSyncVectorTests); the published schema is fixtures/account-sync/linked-account-state-v1.json (the MSGR board
// store's contracts/schemas/linked-account-state-v1.json verbatim); provenance.json pins both and the producer record by
// sha256. The vectors name their own example account (ownAci / peerAci), so the table also builds documents for THIS
// fixture account with the builders below, written independently of the production codec (keys sorted by a separate
// writer, every shape from the producer's docs/linked-account-state.md). The phone end of the Signal session is
// fixtures/sync/phone.mjs (real libsignal); envelopes are encrypted at test time, no phone-made ciphertext is claimed.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const vectorsText = await readFile(new URL('./ios-vectors.json', import.meta.url), 'utf8');
export const vectors = JSON.parse(vectorsText);
export const schemaText = await readFile(new URL('./linked-account-state-v1.json', import.meta.url), 'utf8');
export const schema = JSON.parse(schemaText);
export const provenance = JSON.parse(await readFile(new URL('./provenance.json', import.meta.url), 'utf8'));
export const sha256 = (text) => createHash('sha256').update(text).digest('hex');
export const vectorByName = (name) => {
  const found = vectors.vectors.find((v) => v.name === name);
  if (!found) throw new Error(`no producer vector named ${name}`);
  return found.json;
};

/** The phone-synced direct conversation of the msgr-linked-initial-state-v1 vector (fixtures/sync/ios-vector.json). */
export const alice = '11111111-1111-4111-8111-111111111111', aliceConversation = 'conv-alice';
export const bob = '22222222-2222-4222-8222-222222222222';
/** Plaintext markers carried by the table's documents: none may reach the relay, a log or the disk in the clear. */
export const markers = Object.freeze(['canary-sent-quartz', 'canary-edit-quartz', 'Canary Folder Quartz', 'canary-quote-quartz']);

/** Canonical JSON written independently of the production writer: keys sorted at every level, no whitespace. */
export const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
  : v !== null && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v));

/** Event builders (plain objects; `canonical(event)` is the producer's document text). */
export const events = Object.freeze({
  text: (dest, ts, body, extra = {}) => ({ v: 1, kind: 'sentSync', destinationAci: dest, timestamp: ts, content: { v: 1, kind: 'text', timestamp: ts, body, ...extra } }),
  reaction: (dest, ts, author, targetTs, emoji, remove = false) => ({ v: 1, kind: 'sentSync', destinationAci: dest, timestamp: ts,
    content: { v: 1, kind: 'reaction', timestamp: ts, targetTimestamp: targetTs, targetAuthorAci: author, emoji, remove } }),
  edit: (dest, ts, targetTs, body) => ({ v: 1, kind: 'sentSync', destinationAci: dest, timestamp: ts, content: { v: 1, kind: 'edit', timestamp: ts, targetTimestamp: targetTs, body } }),
  pin: (dest, ts, author, targetTs, unpin = false) => ({ v: 1, kind: 'sentSync', destinationAci: dest, timestamp: ts,
    content: { v: 1, kind: 'pin', timestamp: ts, targetTimestamp: targetTs, targetAuthorAci: author, unpin } }),
  timerUpdate: (dest, ts, seconds) => ({ v: 1, kind: 'sentSync', destinationAci: dest, timestamp: ts, content: { v: 1, kind: 'timerUpdate', timestamp: ts, expireTimerSeconds: seconds } }),
  readSync: (ts, type, author, timestamps) => ({ v: 1, kind: 'readSync', timestamp: ts, type, targetAuthorAci: author, timestamps }),
  deleteSync: (ts, author, targetTs) => ({ v: 1, kind: 'deleteSync', timestamp: ts, targetAuthorAci: author, targetTimestamp: targetTs }),
  blockSync: (ts, peer, blocked) => ({ v: 1, kind: 'blockSync', timestamp: ts, peerAci: peer, blocked }),
  folderSync: (ts, folders) => ({ v: 1, kind: 'folderSync', timestamp: ts, folders }),
  privacySync: (ts, { readReceipts = false, typingIndicators = true, linkPreviews = false, defaultTimerSeconds = 0 } = {}) =>
    ({ v: 1, kind: 'privacySync', timestamp: ts, readReceipts, typingIndicators, linkPreviews, defaultTimerSeconds }),
});
export const folder = (id, name, memberAcis = [], memberGroupIds = []) => ({ id, name, memberAcis, memberGroupIds });

/** Required / allowed keys of one decoded document by the retained schema's $defs (closed objects). */
export function schemaShape(doc) {
  const def = doc.kind === 'sentSync' ? `sentSync${doc.content.kind[0].toUpperCase()}${doc.content.kind.slice(1)}` : doc.kind;
  return schema.$defs[def];
}
/** True when `doc` satisfies the retained schema's closed object shapes (required present, nothing unknown, enums held). */
export function conformsToSchema(doc) {
  const check = (value, def) => {
    if (def.$ref) return check(value, schema.$defs[def.$ref.split('/').pop()]);
    if (def.type === 'object') {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
      if (!def.properties) return true;
      if (!(def.required ?? []).every((k) => Object.hasOwn(value, k))) return false;
      if (def.additionalProperties === false && !Object.keys(value).every((k) => Object.hasOwn(def.properties, k))) return false;
      return Object.entries(value).every(([k, v]) => check(v, def.properties[k]));
    }
    if (def.type === 'array') return Array.isArray(value) && value.every((v) => check(v, def.items));
    if (def.type === 'string') return typeof value === 'string' && (!def.enum || def.enum.includes(value));
    if (def.type === 'integer') return Number.isSafeInteger(value);
    if (def.type === 'boolean') return typeof value === 'boolean';
    return false;
  };
  const shape = schemaShape(doc);
  return Boolean(shape) && check(doc, shape);
}
