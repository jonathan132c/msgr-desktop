// MSGR-11.125-DESKTOP: active sync progress persistence stays bounded as chunks accumulate. Through the PRODUCTION path
// (fixtures/sync/harness.mjs: the real encrypted store, delivery session, real-libsignal own-device sessions on both ends
// and the coordinator; fakes only at the network, clock and timer edges), each accepted chunk persists its own record plus
// ONE bounded processed-guid segment and the small scalar progress record in the per-record `inbox` namespace: never the
// growing processed-guid history, never the `profile` namespace (whose sealed file also holds the applied snapshot).
// The first two tests are the ticket's nit and go red on the base (fixtures/sync/prefix-red-progress.mjs, retained log).
// Every wait is on a production settled() signal, bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { storeDirName } from '../dist/main/device-store.js';
import * as sync from '../dist/main/sync.js';
import { syncHarness } from './fixtures/sync/harness.mjs';
import { chunkDocument, syncFrame, vector } from './fixtures/sync/phone.mjs';

const { readApplied, rememberedEnvelopes, chunkNamespace, chunkRecordId, chunkFormat } = sync;
// The base has no new record ids; the names below are the fix's exports (pinned equal in the shape test), spelled out so this
// suite loads on the base and fails on its ASSERTIONS there.
const legacyId = 'linked-state-sync', scalarId = 'sync-progress', segmentPrefix = 'sync-processed-';
const segmentSize = sync.processedSegmentSize ?? 64;
const progressPut = (p) => p.id === legacyId || p.id === scalarId || p.id.startsWith(segmentPrefix);
const profileBytes = (h) => readFile(join(h.linked.s.dir, storeDirName, 'profile.rec'));
const snapshotBytes = Buffer.from(vector.snapshot, 'utf8');
const vectorRows = (() => { const v = JSON.parse(vector.snapshot); return { contacts: v.contacts, groups: v.groups, conversations: v.conversations, settings: v.settings }; })();
const appliedRows = (h) => { const a = readApplied(h.store()); return a && { contacts: a.contacts, groups: a.groups, conversations: a.conversations, settings: a.settings }; };
/** The vector's snapshot cut into EXACTLY `total` non-empty chunks (1735 bytes, so up to the 1024-chunk bound) as one response. */
const split = (total, { snapshotId = randomUUID(), timestamp = vector.timestamp } = {}) => {
  assert.ok(total <= snapshotBytes.length, 'every chunk carries at least one byte');
  return Array.from({ length: total }, (_, index) => chunkDocument({ index, snapshotId, timestamp, total,
    data: snapshotBytes.subarray(Math.floor((index * snapshotBytes.length) / total), Math.floor(((index + 1) * snapshotBytes.length) / total)) }));
};
/** Groups the progress puts after `from` per handled envelope: each ends with its scalar (or, on the base, its only) progress put. */
const perEnvelope = (h, from) => {
  const groups = [];
  let open = [];
  for (const p of h.puts.slice(from).filter(progressPut)) {
    open.push(p);
    if (p.id === scalarId || p.id === legacyId) { groups.push(open); open = []; }
  }
  return groups;
};
const bytesOf = (group) => group.reduce((n, p) => n + p.size, 0);
async function requested(options) {
  const h = await syncHarness(options);
  await h.sync.start(); await h.settled('request queued and flushed');
  await h.phoneReads();
  return h;
}
const envelopeOf = (h, guid) => h.mailbox.history().received.find((e) => e.guid === guid);
/** Re-hands an already persisted envelope to the coordinator (a redelivery under the same guid) and waits for it. */
const rehand = async (h, guid) => { h.sync.received(envelopeOf(h, guid)); await h.settled(`re-handed ${guid}`); };

test('MSGR-11.125 nit: after an apply, another chunk\'s progress persistence leaves the sealed profile byte-identical', async () => {
  const h = await requested();
  try {
    await h.deliver(await h.frames(vector.chunks));
    const applied = readApplied(h.store()), sealed = await profileBytes(h);
    const frames = await h.frames(split(4, { timestamp: vector.timestamp + 1 }));
    for (const [i, f] of frames.slice(0, -1).entries()) {
      const before = h.puts.length;
      await h.deliver([f]);
      assert.ok(h.puts.slice(before).some(progressPut), `chunk ${i}: its progress persisted`);
      assert.deepEqual(h.puts.slice(before).filter((p) => p.ns === 'profile').map((p) => p.id), [], `chunk ${i}: no profile-namespace put`);
      assert.deepEqual(await profileBytes(h), sealed, `chunk ${i}: the sealed profile (applied snapshot included) is byte-identical`);
    }
    assert.deepEqual(readApplied(h.store()), applied, 'a partial newer response applies nothing');
    await h.deliver([frames.at(-1)]);
    assert.equal(readApplied(h.store()).applied.timestamp, vector.timestamp + 1, 'the newer response still completes and merges');
  } finally { await h.cleanup(); }
});

test('MSGR-11.125 nit: per-chunk progress bytes do not grow with the processed-GUID history', async () => {
  const h = await requested();
  try {
    const frames = await h.frames(split(3 * segmentSize + 8)), before = h.puts.length;
    for (let i = 0; i < frames.length - 1; i += 16) await h.deliver(frames.slice(i, Math.min(i + 16, frames.length - 1)));
    const groups = perEnvelope(h, before), guids = frames.map((f) => JSON.parse(f).guid);
    assert.equal(groups.length, frames.length - 1, 'one progress write per accepted chunk');
    for (let k = segmentSize; k < groups.length; k++) {
      assert.equal(bytesOf(groups[k]), bytesOf(groups[k - segmentSize]), `chunk ${k} persists exactly what chunk ${k - segmentSize} did (${bytesOf(groups[k])} vs ${bytesOf(groups[k - segmentSize])} bytes)`);
      const written = groups[k].map((p) => p.json).join('');
      assert.equal(guids.slice(0, k - segmentSize).filter((g) => written.includes(g)).length, 0, `chunk ${k} rewrites no guid older than its segment`);
    }
  } finally { await h.cleanup(); }
});

test('MSGR-11.125 shape: each chunk writes its record, ONE processed segment and the scalar record, all in the inbox namespace', async () => {
  assert.deepEqual([sync.progressNamespace, sync.progressRecordId, sync.processedSegmentId(3), sync.processedSegmentSize, sync.syncProgressRecordId],
    ['inbox', scalarId, `${segmentPrefix}00000003`, segmentSize, legacyId]);
  assert.ok(sync.processedSegments * segmentSize > rememberedEnvelopes, 'the retained segments hold at least rememberedEnvelopes guids');
  const h = await requested();
  try {
    const snapshotId = randomUUID(), frames = await h.frames(split(segmentSize + 2, { snapshotId })), before = h.puts.length;
    await h.deliver(frames.slice(0, segmentSize + 1));
    const groups = perEnvelope(h, before);
    for (const [k, g] of groups.entries()) {
      assert.deepEqual(g.map((p) => `${p.ns}/${p.id}`), [`inbox/${sync.processedSegmentId(Math.floor(k / segmentSize))}`, `inbox/${scalarId}`], `chunk ${k}`);
    }
    const chunkPuts = h.puts.slice(before).filter((p) => p.ns === chunkNamespace && p.id.startsWith('sync-chunk-'));
    assert.deepEqual(chunkPuts.map((p) => p.id), frames.slice(0, segmentSize + 1).map((_f, i) => chunkRecordId(snapshotId, i)), 'one chunk record per chunk');
    assert.equal(h.store().get('profile', legacyId), undefined, 'a fresh store never writes the legacy record');
    assert.equal(h.store().get('inbox', scalarId).pending.received, `${'1'.repeat(segmentSize + 1)}0`);
  } finally { await h.cleanup(); }
});

test('MSGR-11.125 measurement: persisted progress per chunk is flat at 4, 64 and the 1024-chunk bound, and each snapshot completes', async () => {
  const measured = {};
  for (const total of [4, 64, sync.rememberedEnvelopes]) {
    const h = await requested();
    try {
      const frames = await h.frames(split(total)), before = h.puts.length;
      for (let i = 0; i < frames.length; i += 64) await h.deliver(frames.slice(i, i + 64));
      assert.deepEqual(appliedRows(h), vectorRows, `total ${total}: the snapshot completes and applies the vector`);
      const groups = perEnvelope(h, before).slice(0, total - 1).map(bytesOf);
      assert.equal(groups.length, total - 1, `total ${total}: one progress write per non-final chunk`);
      const segments = h.puts.slice(before).filter((p) => p.id.startsWith(segmentPrefix)).map((p) => p.size);
      measured[total] = { chunks: total, perChunkMin: Math.min(...groups), perChunkMax: Math.max(...groups), segmentMax: Math.max(...segments),
        profilePuts: h.puts.slice(before).filter((p) => p.ns === 'profile').reduce((n, p) => ({ ...n, [p.id]: (n[p.id] ?? 0) + 1 }), {}) };
      // Flat: what one chunk persists varies only with its position inside one bounded segment, never with the chunks before it.
      assert.ok(measured[total].perChunkMax - measured[total].perChunkMin <= segmentSize * 40, `total ${total}: flat ${JSON.stringify(measured[total])}`);
    } finally { await h.cleanup(); }
  }
  // Checked after every total was measured, so the base's red run reports its growth at the 1024-chunk bound too.
  for (const total of Object.keys(measured)) {
    assert.ok(measured[total].segmentMax <= segmentSize * 40 + 64, `total ${total}: a segment holds at most ${segmentSize} guids`);
    assert.deepEqual(measured[total].profilePuts, { [sync.linkedStateRecordId]: 1 }, `total ${total}: the profile is written once, by the apply`);
  }
  // Across totals only the scalar's received-index bitmap (one character per index of the response) and the fill of one bounded
  // segment (a 64-chunk response's last non-final chunk sees 63 guids, a full segment 64) differ.
  assert.ok(measured[1024].perChunkMax - measured[64].perChunkMax <= 1024 - 64 + 64, `bounded across totals ${JSON.stringify(measured)}`);
  const retained = new URL('./fixtures/sync/retained/progress-writes.json', import.meta.url);
  const evidence = { ticket: 'MSGR-11.125-DESKTOP', unit: 'JSON characters of the progress puts (processed segment + scalar record) per accepted non-final chunk',
    command: 'node --test test/sync-progress-writes.test.mjs (MSGR_PROGRESS_EVIDENCE=write rewrites this file)',
    preFix: 'the same measurement on the base: test/fixtures/sync/retained/prefix-red-progress-writes.log (fixtures/sync/prefix-red-progress.mjs)', segmentSize, measured };
  if (process.env.MSGR_PROGRESS_EVIDENCE === 'write') await writeFile(retained, `${JSON.stringify(evidence, null, 2)}\n`);
  assert.deepEqual(JSON.parse(await readFile(retained, 'utf8')).measured, measured, 'the retained measurement matches this run');
});

test('MSGR-11.125 duplicates: a guid in the current segment, an older retained segment or only the legacy record is ignored with no write', async () => {
  const h = await requested();
  try {
    const frames = await h.frames(split(segmentSize + 4)), guids = frames.map((f) => JSON.parse(f).guid);
    await h.deliver(frames.slice(0, segmentSize + 3));
    for (const [name, guid] of [['current segment', guids[segmentSize + 1]], ['older segment', guids[0]]]) {
      const before = h.puts.length, opened = h.opens.length, progress = JSON.stringify(h.store().get('inbox', scalarId));
      await rehand(h, guid);
      assert.equal(h.opens.length, opened, `${name}: not decrypted again`);
      assert.deepEqual(h.puts.slice(before), [], `${name}: nothing written in any namespace`);
      assert.equal(JSON.stringify(h.store().get('inbox', scalarId)), progress, `${name}: progress unchanged`);
    }
    assert.equal(readApplied(h.store()), null, 'nothing applied twice or early');
    await h.deliver([frames.at(-1)]);
    assert.deepEqual(appliedRows(h), vectorRows);
  } finally { await h.cleanup(); }
  // The legacy case: a store whose progress exists only as the earlier profile record (written before any new-format save).
  const l = await syncHarness();
  try {
    const remembered = syncFrame({ sourceAci: l.ctx.aci, content: Buffer.from('never decrypted').toString('base64') });
    const fresh = syncFrame({ sourceAci: l.ctx.aci, content: Buffer.from('refused by decrypt').toString('base64') });
    await l.store().put('profile', legacyId, { format: sync.syncProgressFormat, processed: [JSON.parse(remembered).guid], pending: null, done: [],
      latest: null, requests: 0, unanswered: 0, devices: [1], refresh: [], cursor: null });
    let before = l.puts.length;
    await l.deliver([remembered]);
    assert.equal(l.opens.length, 0, 'legacy-only guid: not decrypted');
    assert.deepEqual(l.puts.slice(before), [], 'legacy-only guid: nothing written');
    before = l.puts.length;
    await l.deliver([fresh]);
    assert.equal(l.opens.length, 1, 'an unremembered guid is processed (positive control)');
    assert.deepEqual(l.puts.slice(before).filter((p) => p.ns === 'profile'), [{ ns: 'profile', id: legacyId, size: 4, json: 'null' }],
      'the first new-format save tombstones the legacy record exactly once');
    assert.deepEqual(l.store().get('inbox', sync.processedSegmentId(0)).guids, [JSON.parse(remembered).guid, JSON.parse(fresh).guid], 'the window migrated');
    before = l.puts.length;
    await rehand(l, JSON.parse(remembered).guid);
    assert.deepEqual(l.puts.slice(before), [], 'the migrated guid is still remembered');
    assert.equal(l.opens.length, 1);
  } finally { await l.cleanup(); }
});

test('MSGR-11.125 window: past rememberedEnvelopes guids the oldest segment\'s slot is reused and the retained window still dedups', async () => {
  const h = await requested();
  try {
    const count = sync.processedSegments * segmentSize + 3;
    const frames = await h.frames(Array.from({ length: count }, () => vector.filler)), guids = frames.map((f) => JSON.parse(f).guid);
    for (let i = 0; i < frames.length; i += 64) await h.deliver(frames.slice(i, i + 64));
    const head = sync.processedSegments;
    assert.equal(h.store().get('inbox', scalarId).head, head);
    // MSGR-11.145-DESKTOP (superseding the earlier null-tombstone pin): the evicted segment 0's slot now holds segment 17.
    assert.deepEqual(h.store().get('inbox', sync.processedSegmentId(0))?.guids, guids.slice(-3), 'the evicted segment\'s slot holds the newest segment');
    assert.equal(h.store().get('inbox', sync.processedSegmentId(1)).guids.length, segmentSize, 'the oldest retained segment is intact');
    for (const p of h.puts.filter(progressPut)) assert.ok(p.size <= 4096, `${p.id} stays bounded (${p.size})`);
    const before = h.puts.length, opened = h.opens.length;
    await rehand(h, guids[segmentSize]);
    assert.equal(h.opens.length, opened, 'a guid of the oldest retained segment is still ignored');
    assert.deepEqual(h.puts.slice(before), []);
  } finally { await h.cleanup(); }
});

// MSGR-11.145-DESKTOP: logical segment n lives in the ring slot n % processedSegments, so evicted segments are reused, never
// left as permanent null files every launch reads. Ids and formats are literals so this suite loads on the base (red there on
// its assertions: fixtures/sync/prefix-red-msgr-11-145.mjs, retained/msgr-11-145-prefix-red.log).
const ring = sync.processedSegments ?? 17;
const segmentId = (n) => `${segmentPrefix}${String(n).padStart(8, '0')}`;
const absoluteFormat = 'msgr-linked-state-sync/2', ringFormat = 'msgr-linked-state-sync/3';
const segmentPuts = (h, from = 0) => h.puts.slice(from).filter((p) => p.ns === 'inbox' && p.id.startsWith(segmentPrefix));
const fillers = async (h, count) => {
  const frames = await h.frames(Array.from({ length: count }, () => vector.filler));
  for (let i = 0; i < frames.length; i += 64) await h.deliver(frames.slice(i, i + 64));
  return frames.map((f) => JSON.parse(f).guid);
};

test('MSGR-11.145 nit: past a full window cycle at most processedSegments segment records exist and eviction writes no null', async () => {
  const h = await requested();
  try {
    const before = h.puts.length, guids = await fillers(h, (ring + 3) * segmentSize);
    const head = ring + 2, written = segmentPuts(h, before);
    assert.equal(h.store().get('inbox', scalarId).head, head, 'the logical head keeps counting');
    assert.ok(new Set(written.map((p) => p.id)).size <= ring, `distinct segment ids written: ${new Set(written.map((p) => p.id)).size} (at most ${ring})`);
    assert.deepEqual(written.filter((p) => p.json === 'null').map((p) => p.id), [], 'no segment is evicted into a null tombstone');
    for (let n = head - ring + 1; n <= head; n++) {
      assert.deepEqual(h.store().get('inbox', segmentId(n % ring))?.guids, guids.slice(n * segmentSize, (n + 1) * segmentSize), `segment ${n} in slot ${n % ring}`);
    }
    for (let n = ring; n <= head; n++) assert.equal(h.store().get('inbox', segmentId(n)), undefined, `no record at the absolute id ${n}`);
    // Dedup still holds: the oldest retained segment's guid is ignored, an evicted one is processed again (positive control).
    let opened = h.opens.length, from = h.puts.length;
    await rehand(h, guids[(head - ring + 1) * segmentSize]);
    assert.equal(h.opens.length, opened, 'a guid of the oldest retained segment is not decrypted again');
    assert.deepEqual(h.puts.slice(from), [], 'and writes nothing');
    opened = h.opens.length;
    await rehand(h, guids[0]);
    assert.equal(h.opens.length, opened + 1, 'an evicted guid is processed again (positive control)');
  } finally { await h.cleanup(); }
});

test('MSGR-11.145 restart: a relaunch over a cycled ring head re-processes nothing and keeps head, pending and cursor', async () => {
  const h = await requested();
  let current = h;
  try {
    const guids = await fillers(h, (ring + 1) * segmentSize + 5);
    const progress = h.store().get('inbox', scalarId);
    assert.equal(progress.head, ring + 1);
    current = await h.restart(); await current.sync.start(); await current.settled('relaunch over a cycled head: inbox replayed');
    assert.equal(current.opens.length, 0, 'nothing decrypted again');
    assert.deepEqual(segmentPuts(current), [], 'no segment written at startup');
    const resumed = current.store().get('inbox', scalarId);
    assert.deepEqual([resumed.head, resumed.pending, resumed.cursor], [progress.head, progress.pending, progress.cursor], 'head, pending and cursor survived');
    const from = current.puts.length;
    for (const guid of [guids.at(-1), guids[2 * segmentSize]]) await rehand(current, guid);
    assert.equal(current.opens.length, 0, 'the newest and the oldest retained segments still dedup across the relaunch');
    assert.deepEqual(current.puts.slice(from), []);
  } finally { await current.cleanup(); }
});

test('MSGR-11.145 migration: an absolute-layout /2 store with head >= processedSegments dedups, then moves its window into slots once', async () => {
  const h = await requested();
  try {
    const head = ring + 3, low = head - ring + 1, fake = (n) => Array.from({ length: segmentSize }, (_v, i) => `seg-${n}-${i}`);
    const frames = await h.frames([vector.filler, vector.filler, vector.filler]), opened = h.opens.length;
    const [known, fresh] = frames.map((f) => JSON.parse(f));
    const window = {};
    for (let n = low; n <= head; n++) window[n] = n === ring + 1 ? [...fake(n).slice(1), known.guid] : n === head ? fake(n).slice(0, 5) : fake(n);
    for (let n = 0; n < low; n++) await h.store().put('inbox', segmentId(n), null);
    for (let n = low; n <= head; n++) await h.store().put('inbox', segmentId(n), { format: 'msgr-linked-state-processed/1', guids: window[n] });
    await h.store().put('inbox', scalarId, { ...h.store().get('inbox', scalarId), format: absoluteFormat, head });
    let from = h.puts.length;
    await h.deliver([frames[0]]);
    assert.equal(h.opens.length, opened, 'a guid at an absolute id >= processedSegments still dedups before any save');
    assert.deepEqual(h.puts.slice(from).filter(progressPut), [], 'and writes no progress');
    from = h.puts.length;
    await h.deliver([frames[1]]);
    assert.equal(h.opens.length, opened + 1, 'an unremembered guid is processed (positive control)');
    const puts = h.puts.slice(from).filter(progressPut).map((p) => `${p.id}=${p.json === 'null' ? 'null' : 'segment'}`);
    const moved = Array.from({ length: head - ring + 1 }, (_v, i) => ring + i);
    assert.deepEqual(puts, [...moved.map((n) => `${segmentId(n % ring)}=segment`), ...moved.map((n) => `${segmentId(n)}=null`),
      `${segmentId(head % ring)}=segment`, `${scalarId}=segment`], 'moves, ONE tombstone per moved absolute id, the guid, then the scalar');
    assert.equal(h.store().get('inbox', scalarId).format, ringFormat);
    for (let n = low; n <= head; n++) {
      assert.deepEqual(h.store().get('inbox', segmentId(n % ring)).guids, n === head ? [...window[n], fresh.guid] : window[n], `segment ${n} in slot ${n % ring}`);
    }
    for (const n of moved) assert.equal(h.store().get('inbox', segmentId(n)), null, `absolute id ${n} tombstoned`);
    from = h.puts.length;
    await rehand(h, known.guid);
    assert.equal(h.opens.length, opened + 1, 'the moved guid is still remembered');
    assert.deepEqual(h.puts.slice(from), []);
    from = h.puts.length;
    await h.deliver([frames[2]]);
    assert.deepEqual(h.puts.slice(from).filter(progressPut).map((p) => p.id), [segmentId(head % ring), scalarId], 'later saves write one slot + the scalar, no further tombstone');
  } finally { await h.cleanup(); }
});

test('MSGR-11.145 fail closed: an off-schema record in the slot a new segment would reuse is never overwritten', async () => {
  const h = await requested();
  try {
    const offSchema = { format: 'msgr-linked-state-processed/1', guids: [7] };
    await h.store().put('inbox', segmentId(ring - 1), { format: 'msgr-linked-state-processed/1', guids: Array.from({ length: segmentSize }, (_v, i) => `full-${i}`) });
    await h.store().put('inbox', segmentId(0), offSchema);
    await h.store().put('inbox', scalarId, { ...h.store().get('inbox', scalarId), head: ring - 1 });
    const from = h.puts.length;
    await h.deliver(await h.frames([vector.filler]));
    assert.deepEqual(h.store().get('inbox', segmentId(0)), offSchema, 'the off-schema occupant is never overwritten');
    assert.deepEqual(h.puts.slice(from).filter(progressPut), [], 'no progress written over it');
    assert.equal(h.store().get('inbox', scalarId).head, ring - 1);
  } finally { await h.cleanup(); }
});

// MSGR-11.138-DESKTOP: start()'s one replay checkpoint remembers several guids in ONE saveProgress. Over an in-memory store it
// must leave exactly the ring-slot records that remembering them one at a time leaves (MSGR-11.145: no eviction null, at most
// processedSegments segment records), never a segment past processedSegmentSize, and write the scalar once.
test('MSGR-11.138 bounds: a multi-guid save fills and opens ring slots exactly as single-guid saves do', async () => {
  const { readProgress, saveProgress } = await import('../dist/main/sync-progress.js');
  const memory = () => {
    const records = new Map(), puts = [];
    return { records, puts, get: (ns, id) => records.get(`${ns}/${id}`), put: async (ns, id, v) => { puts.push(id); records.set(`${ns}/${id}`, structuredClone(v)); } };
  };
  const full = ring - 1;
  const seeded = Array.from({ length: ring }, () => Array.from({ length: segmentSize }, () => randomUUID()));
  const seed = async (s) => {
    for (let n = 0; n < ring; n++) await s.put('inbox', segmentId(n), { format: 'msgr-linked-state-processed/1', guids: seeded[n] });
    await saveProgress(s, { ...readProgress(s), legacy: null, head: full });
    s.puts.length = 0;
  };
  const guids = Array.from({ length: segmentSize + 6 }, () => randomUUID());
  const batched = memory(), single = memory();
  await seed(batched); await seed(single);
  for (const g of guids) await saveProgress(single, readProgress(single), g);
  await saveProgress(batched, { ...readProgress(batched), cursor: guids.at(-1) }, guids);
  const head = full + 2, at = (s, n) => s.get('inbox', segmentId(n));
  // Logical segments ring and ring + 1 reuse slots 0 and 1: one put each, no null tombstone, then the scalar once.
  assert.deepEqual(batched.puts, [segmentId(0), segmentId(1), scalarId], 'one put per touched slot, no eviction null, the scalar once');
  assert.equal(batched.get('inbox', scalarId).head, head);
  for (let n = 0; n < ring; n++) assert.deepEqual(at(batched, n), at(single, n), `slot ${n} equals the single-guid result`);
  for (let n = ring; n <= head; n++) assert.equal(at(batched, n), undefined, `no record at the absolute id ${n}`);
  for (const [key, v] of batched.records) if (key.includes(segmentPrefix)) assert.ok(v && v.guids.length <= segmentSize, `${key} within the segment bound`);
  assert.deepEqual(at(batched, 0).guids, guids.slice(0, segmentSize));
  assert.deepEqual(at(batched, 1).guids, guids.slice(segmentSize));
  // Review nit: a tail longer than the window writes each ring slot at most once (the guids that would leave the window
  // within this same save are never written), and still leaves exactly what single-guid saves leave.
  const long = Array.from({ length: (ring + 3) * segmentSize + 5 }, () => randomUUID());
  const longBatched = memory(), longSingle = memory();
  await seed(longBatched); await seed(longSingle);
  for (const g of long) await saveProgress(longSingle, readProgress(longSingle), g);
  await saveProgress(longBatched, readProgress(longBatched), long);
  const slotPuts = longBatched.puts.filter((id) => id.startsWith(segmentPrefix));
  assert.deepEqual(slotPuts, [...new Set(slotPuts)], `each ring slot put at most once (${slotPuts.length} puts, ${new Set(slotPuts).size} slots)`);
  assert.ok(slotPuts.length <= ring, 'at most processedSegments segment puts');
  assert.equal(longBatched.get('inbox', scalarId).head, longSingle.get('inbox', scalarId).head, 'the same logical head');
  for (let n = 0; n < ring; n++) assert.deepEqual(at(longBatched, n), at(longSingle, n), `long tail: slot ${n} equals the single-guid result`);
});

test('MSGR-11.125 restart: a relaunch resumes the pending response from the cursor and re-processes nothing', async () => {
  const h = await requested();
  let current = h;
  try {
    const frames = await h.frames(split(segmentSize + 6)), guids = frames.map((f) => JSON.parse(f).guid);
    await h.deliver(frames.slice(0, segmentSize + 2));
    const progress = h.store().get('inbox', scalarId);
    current = await h.restart(); await current.sync.start(); await current.settled('relaunch: inbox replayed');
    assert.equal(current.opens.length, 0, 'nothing decrypted again');
    // The only startup writes are the unapplied sync's re-request (its seal's ratchet record and its count in the scalar record):
    // no guid segment, chunk or profile record.
    assert.deepEqual(current.puts.map((p) => `${p.ns}/${p.id}`), ['inbox/own-session/1', `inbox/${scalarId}`], 'the re-request alone');
    const resumed = current.store().get('inbox', scalarId);
    assert.deepEqual([resumed.pending, resumed.cursor, resumed.head, resumed.requests], [progress.pending, progress.cursor, progress.head, progress.requests + 1],
      'pending, cursor and window survived');
    const settledPuts = current.puts.length;
    for (const guid of [guids[0], guids[segmentSize + 1]]) await rehand(current, guid);
    assert.equal(current.opens.length, 0, 'remembered guids across the relaunch'); assert.deepEqual(current.puts.slice(settledPuts), []);
    await current.deliver(frames.slice(segmentSize + 2));
    assert.deepEqual(appliedRows(current), vectorRows, 'the response completes after the relaunch');
  } finally { await current.cleanup(); }
});

test('MSGR-11.125 migration: a legacy-only store recovers its pending response and migrates with ONE legacy tombstone', async () => {
  const h = await syncHarness();
  try {
    const snapshotId = randomUUID(), chunks = split(2, { snapshotId }), first = JSON.parse(chunks[0]);
    await h.store().put(chunkNamespace, chunkRecordId(snapshotId, 0), { format: chunkFormat, data: first.data });
    await h.store().put('profile', legacyId, { format: sync.syncProgressFormat, processed: [], pending: { timestamp: vector.timestamp, snapshotId, total: 2, received: '10' },
      done: [], latest: { timestamp: vector.timestamp, snapshotId }, requests: 3, unanswered: 2, devices: [1], refresh: [] });
    assert.equal(h.sync.status().state, 'receiving', 'the legacy pending response is read');
    const before = h.puts.length;
    await h.sync.start(); await h.settled('legacy store: request queued');
    assert.deepEqual(h.puts.slice(before).filter((p) => p.ns === 'profile').map((p) => p.json), ['null'], 'exactly one profile put: the tombstone');
    const migrated = h.store().get('inbox', scalarId);
    assert.deepEqual([migrated.pending.received, migrated.requests, migrated.head], ['10', 4, -1], 'scalars carried over, the request counted');
    assert.equal(h.store().get('profile', legacyId), null);
    await h.phoneReads();
    const after = h.puts.length;
    await h.deliver(await h.frames([chunks[1]]));
    assert.deepEqual(appliedRows(h), vectorRows, 'the legacy partial response completes with the remaining chunk');
    assert.deepEqual(h.puts.slice(after).filter((p) => p.ns === 'profile').map((p) => p.id), [sync.linkedStateRecordId], 'no further legacy write');
  } finally { await h.cleanup(); }
});

test('MSGR-11.125 fail closed: an off-schema scalar, segment or legacy record is unavailable and never overwritten; a null legacy record never falls back', async () => {
  for (const [name, ns, id, value] of [['scalar', 'inbox', scalarId, { format: 'msgr-linked-state-sync/2', head: 'x' }],
    ['segment', 'inbox', `${segmentPrefix}00000000`, { format: 'msgr-linked-state-processed/1', guids: [7] }],
    ['legacy', 'profile', legacyId, { format: sync.syncProgressFormat, processed: 'x' }]]) {
    const h = name === 'legacy' ? await syncHarness() : await requested();
    try {
      if (name === 'segment') await h.store().put('inbox', scalarId, { ...h.store().get('inbox', scalarId), head: 0 });
      await h.store().put(ns, id, value);
      if (name !== 'segment') assert.equal(h.sync.status().state, 'unavailable', `${name}: status fails closed`);
      const before = h.puts.length;
      if (name === 'legacy') { await h.sync.start(); await h.settled('off-schema legacy: start'); } else await h.deliver(await h.frames(split(2).slice(0, 1)));
      assert.deepEqual(h.store().get(ns, id), value, `${name}: never overwritten`);
      assert.deepEqual(h.puts.slice(before).filter(progressPut), [], `${name}: no progress written over it`);
      assert.equal(readApplied(h.store()), null);
    } finally { await h.cleanup(); }
  }
  const h = await syncHarness();
  try {
    await h.store().put('profile', legacyId, null);
    assert.equal(h.sync.status().state, 'requesting', 'a null legacy record reads as no progress');
    const before = h.puts.length;
    await h.sync.start(); await h.settled('null legacy: request queued');
    assert.deepEqual(h.puts.slice(before).filter((p) => p.ns === 'profile'), [], 'no second tombstone');
    assert.equal(h.store().get('inbox', scalarId).requests, 1);
  } finally { await h.cleanup(); }
});
