// Online-delivery latency evidence contract (MSGR-14.1-DESKTOP AC2), shared by the producer (fixtures/messages/write-retained.mjs,
// `npm run messages:evidence`) and the gate (test/messages-latency.test.mjs), the split of fixtures/search/bench-evidence.mjs:
// `npm run check` never re-times anything; it verifies the RETAINED per-OS artifact, stamped with a digest over every source
// that decides what was measured, so a source change without a fresh run goes red. The <= 1 s figure is the story's PROPOSED
// target: the artifact records raw timestamps and whether the proposal was met; it is never a verified pass, and the
// network is the controlled in-process relay fake (no real network delay): real-network latency stays an incomplete observation.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const ticket = 'MSGR-14.1-DESKTOP', schema = 'msgr-message-latency/1';
export const repoRoot = new URL('../../../', import.meta.url);
export const retainedDir = new URL('retained/', import.meta.url);
export const reportName = (platform, arch) => `latency-${platform}-${arch}.json`;
export const proposedTargetMs = 1000, runs = 20;
export const network = 'controlled: fixtures/sync/harness.mjs in-process relay fake answering as msgr-server (no network delay, no loss); real-network latency is not measured here';
export const metrics = Object.freeze({
  send: 'messages.send (production dispatcher) called -> the delivery session reported the 200 answer to its PUT /v1/messages/<peer> (sealed to every device)',
  receive: 'pushed 1:1 frame handed to the socket sink -> persisted, acknowledged, decrypted and written to the history and chat activity (every consumer settled)',
});
export const latencySources = Object.freeze(['src/main/messages.ts', 'src/main/messages-codec.ts', 'src/main/link-native.ts', 'src/main/outbox.ts',
  'src/main/delivery.ts', 'src/main/delivery-ports.ts', 'src/main/search.ts', 'src/main/search-api.ts', 'src/main/chats.ts', 'src/main/account-sync.ts', 'src/main/device-store.ts',
  'test/fixtures/messages/harness.mjs', 'test/fixtures/messages/peers.mjs', 'test/fixtures/messages/write-retained.mjs', 'test/fixtures/messages/latency-evidence.mjs',
  // MSGR-14.4-DESKTOP: the quote re-derivation messages.ts send() calls.
  'src/main/quotes.ts',
  // MSGR-15.2-DESKTOP: the safety gate messages.ts seal() consults on every 1:1 send.
  'src/main/safety-numbers.ts',
  // MSGR-14.18-DESKTOP: the send-policy reads messages.ts send() and seal() consult (blockedDirect, typingMayLeave).
  'src/main/messages-policy.ts',
  // MSGR-14.25-DESKTOP: relay acknowledgement updates the local text's persisted sending state on the message lane.
  'src/main/message-send-state.ts', 'test/fixtures/sync/harness.mjs',
  // messages.ts's split-out public surface (its send constants and ports), re-exported unchanged.
  'src/main/messages-api.ts']);

export async function latencyDigest(root = repoRoot) {
  const hash = createHash('sha256');
  for (const file of latencySources) {
    const text = (await readFile(new URL(file, root), 'utf8')).replace(/\r\n/g, '\n');
    hash.update(`${file}\0${text.length}\0${text}\0`);
  }
  return hash.digest('hex');
}
/** Nearest-rank percentile; the summary the gate re-derives from the raw timestamps. */
export const percentile = (values, p) => { const s = [...values].sort((a, b) => a - b); return s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)] ?? 0; };
export const round = (ms) => Math.round(ms * 100) / 100;
export function summarize(raw) {
  const ms = raw.map((r) => round(r.end - r.start));
  return { count: ms.length, p50Ms: percentile(ms, 50), p95Ms: percentile(ms, 95), maxMs: Math.max(...ms), metProposed: Math.max(...ms) <= proposedTargetMs };
}
