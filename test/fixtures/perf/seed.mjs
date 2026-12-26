// MSGR-16.16-DESKTOP: the deterministic seeds the startup and memory benches measure over (TEST BUILD ONLY). Everything is derived from a
// fixed mulberry32 seed, so the same seed always yields the same chat list and the same images, on any host. The chat list is a closed
// msgr-linked-initial-state-v1 snapshot a fixture phone (real libsignal, fixtures/sync/phone.mjs) sends over the PRODUCTION initial-sync
// path into a REAL encrypted device store, exactly as fixtures/chats/state.mjs does; activity goes through the production chats.ts writer.
// The one deviation: the store's key wrap is `perfSecretStore()` (real AES-256-GCM under a fixed bench key, never an OS keychain), because
// a store seeded once by the node parent must reopen in each launched Electron process (the fake-secret-store.mjs key lives in memory).
// The OS keychain unwrap is therefore NOT on the measured path: a named gap in the startup artifact.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { openDeviceStore } from '../../../dist/main/device-store.js';
import { createChats } from '../../../dist/main/chats.js';
import { syncHarness } from '../sync/harness.mjs';
import { chunkSnapshot } from '../sync/phone.mjs';
import { linkHarness, phoneEnvelope } from '../provisioning/flow.mjs';
import { chunk } from '../attachments/exif-fixtures.mjs';

/** mulberry32: a small deterministic PRNG, so the same seed always yields the same fixture. */
export const prng = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const first = ['Mara', 'Priya', 'Jonas', 'Lena', 'Ines', 'Tomas', 'Noor', 'Omar', 'Elif', 'Kofi', 'Sana', 'Luka', 'Ada', 'Ravi', 'Yuki', 'Bea', 'Idris', 'Mina', 'Aldo', 'Zora'];
const last = ['Okafor', 'Lal', 'Reyes', 'Novak', 'Haddad', 'Silva', 'Berg', 'Ito', 'Park', 'Moreau', 'Adeyemi', 'Rossi', 'Kaya', 'Lindqvist', 'Costa', 'Tran'];
const hex = (rand, n) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join('');
/** A lowercase v4-shaped aci drawn from `rand`. */
export const aciFrom = (rand) => `${hex(rand, 8)}-${hex(rand, 4)}-4${hex(rand, 3)}-8${hex(rand, 3)}-${hex(rand, 12)}`;

/** The wrap the bench's seeded store uses: AES-256-GCM under a fixed bench key (a test fixture, never an OS keychain). */
export function perfSecretStore() {
  const osKey = createHash('sha256').update('msgr-perf-bench-store-wrap/1').digest();
  return {
    availability: async () => 'available',
    async wrapKey(key) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', osKey, iv); const body = Buffer.concat([c.update(key.toString('hex'), 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), body]); },
    async unwrapKey(blob) { const d = createDecipheriv('aes-256-gcm', osKey, blob.subarray(0, 12)); d.setAuthTag(blob.subarray(12, 28)); return Buffer.from(Buffer.concat([d.update(blob.subarray(28)), d.final()]).toString('utf8'), 'hex'); },
  };
}

/** The closed phone snapshot: `chats` direct conversations (one pinned in six, unread and a request mixed in), a username so onboarding routes to `done`. */
export function chatSnapshot({ seed, chats }) {
  const rand = prng(seed), titles = new Set(), conversations = [], contacts = [];
  for (let i = 0; i < chats; i++) {
    let title; do { title = `${first[Math.floor(rand() * first.length)]} ${last[Math.floor(rand() * last.length)]}`; } while (titles.has(title));
    titles.add(title);
    const aci = aciFrom(rand);
    contacts.push({ aci, numberHashes: [], username: `${title.split(' ')[0].toLowerCase()}.${String(i % 100).padStart(2, '0')}` });
    conversations.push({ id: `perf-${i}`, kind: 'direct', recipientAci: aci, title, timerSeconds: 0, pinned: i % 6 === 0, blocked: false, requestState: 'accepted' });
  }
  return { v: 1, contacts, groups: [], conversations, settings: { readReceipts: true, typingIndicators: true, linkPreviews: false, defaultTimerSeconds: 0,
    numberVisibility: 'nobody', findByNumber: 'nobody', username: 'perf_bench.01' } };
}

/** The base clock of the seeded activity (a fixed instant, so a row's unread and time never depend on the host). */
export const seedClock = 1800000900000;

/**
 * Seeds a linked, synced store in `dir` (created) through the production link flow and initial-sync path, wrapped by perfSecretStore().
 * Returns what the launcher needs to judge the window: the listed row count and the titles. The store is closed on return.
 */
export async function seedStore(dir, { seed, chats }) {
  const secret = perfSecretStore();
  const opened = await openDeviceStore(dir, secret);
  if (!opened.ok) throw new Error(`seed store did not open: ${opened.reason}`);
  const link = linkHarness({ store: opened.store }), shown = await link.flow.newCode(), phone = phoneEnvelope(shown);
  link.channels[0].deliver(phone.frame); await link.flow.settled();
  const ctx = link.flow.context();
  if (ctx.state !== 'ready-for-initial-sync') throw new Error('seed: the store did not link');
  const device = { s: { store: opened.store, reopen: () => openDeviceStore(dir, secret), cleanup: async () => { opened.store.close(); } }, flow: link.flow, ctx, phone };
  const h = await syncHarness({ device, now: seedClock });
  const snapshot = chatSnapshot({ seed, chats });
  try {
    await h.sync.start(); await h.settled('snapshot request sent'); await h.phoneReads();
    await h.deliver(await h.frames(chunkSnapshot(Buffer.from(JSON.stringify(snapshot), 'utf8'))));
    if (h.sync.status().state !== 'applied') throw new Error('seed: the snapshot did not apply');
    const rand = prng(seed ^ 0x5eed), list = createChats({ store: () => h.store(), linked: () => true, drafts: () => h.mailbox.drafts(), now: () => seedClock });
    for (const [i, c] of snapshot.conversations.entries()) {
      if (i % 3 === 0) await list.recordConversationActivity(c.id, { at: seedClock - Math.floor(rand() * 5 * 86_400_000), unreadCount: i % 5, mentioned: false });
    }
    const rows = list.rows();
    return { listed: rows.length, titles: rows.map((r) => r.title) };
  } finally { await h.cleanup(); }
}

const u32be = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** One deterministic opaque RGB PNG (`width` x `height`): a seeded two-colour diagonal gradient with seeded stripes, so its thumbnail and viewer pixels are non-trivial. */
export function seededPng(rand, width = 800, height = 600) {
  const a = [Math.floor(rand() * 200) + 20, Math.floor(rand() * 200) + 20, Math.floor(rand() * 200) + 20], b = [Math.floor(rand() * 200) + 20, Math.floor(rand() * 200) + 20, Math.floor(rand() * 200) + 20];
  const stripe = 8 + Math.floor(rand() * 40), raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const t = (x / width + y / height) / 2, dark = Math.floor(x / stripe) % 2 === 0 ? 0 : 24, at = y * (1 + width * 3) + 1 + x * 3;
    for (let k = 0; k < 3; k++) raw[at + k] = Math.max(0, Math.min(255, Math.round(a[k] + (b[k] - a[k]) * t) - dark));
  }
  return Buffer.concat([signature, chunk('IHDR', Buffer.concat([u32be(width), u32be(height), Buffer.from([8, 2, 0, 0, 0])])), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
/** The fixed image corpus: `count` distinct PNGs from one seed. */
export const imageCorpus = (seed, count) => { const rand = prng(seed); return Array.from({ length: count }, () => seededPng(rand)); };
