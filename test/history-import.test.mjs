// MSGR-12.8-DESKTOP AC1/AC2: the PRODUCTION history import (dist/main/history-import.js) over a real encrypted store the
// production link flow linked, a REAL native link-session key handed over as the link flow hands it, the production
// attachment routes + signed GET, and the production history / chat-activity writers. The phone (fixtures/history/phone.mjs)
// builds a genuine archive with the published derivation, independently of the desktop codec; the relay and object store
// are capturing fakes (fixtures/history/harness.mjs). Time, the decision timer, the network and the applied signal are
// controlled; every wait is on the service's own settled() signal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachmentRecordId, storedAttachmentId } from '../dist/main/attachments.js';
import { expirySeconds } from '../dist/main/history-codec.js';
import { decisionWaitMs, historyFormat } from '../dist/main/history-import.js';
import { messageRef } from '../dist/main/search.js';
import { peerOpen } from './fixtures/attachments/harness.mjs';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { historyHarness } from './fixtures/history/harness.mjs';
import { dayMs, phonePartKey, sealDecision } from './fixtures/history/phone.mjs';
import { otherAci as peer } from './fixtures/provisioning/phone.mjs';
import { within } from './fixtures/unlink/harness.mjs';

const member = '11111111-2222-4333-8444-555555555555';
const marker = (n) => `garnet-history-${n}`;
const mediaBytes = (n, size = 2000) => { const b = Buffer.alloc(size); for (let at = 0; at < size; at += 20) b.write(`garnet-media-${n}`.padEnd(20, '.'), at, 'latin1'); return b; };
/** The archive these tests use: direct, group and Note to Self text, three media files on each side of the 45-day window. */
function story(now) {
  const cutoff = now - 45 * dayMs;
  return {
    cutoff,
    conversations: [{ id: 'c1', kind: 'direct', peerAci: peer, title: 'Ana' }, { id: 'c2', kind: 'group', title: 'Climbers' }, { id: 'c3', kind: 'noteToSelf' }],
    messages: [
      { body: marker('old-text'), conversationId: 'c1', direction: 'incoming', id: 'm1', senderAci: peer, timestamp: now - 400 * dayMs },
      { body: marker('at-cutoff'), conversationId: 'c1', direction: 'outgoing', id: 'm2', timestamp: cutoff },
      { body: marker('before-cutoff'), conversationId: 'c1', direction: 'incoming', id: 'm3', senderAci: peer, timestamp: cutoff - 1 },
      { body: marker('group'), conversationId: 'c2', direction: 'incoming', id: 'm4', senderAci: member, timestamp: now - 2 * dayMs },
      { conversationId: 'c1', direction: 'incoming', id: 'm5', senderAci: peer, timestamp: now - dayMs },
      { body: marker('note'), conversationId: 'c3', direction: 'outgoing', id: 'm6', timestamp: now - 3 * dayMs },
    ],
    media: [{ messageId: 'm2', contentType: 'image/jpeg', bytes: mediaBytes('at-cutoff'), fileName: 'a.jpg' },
      { messageId: 'm3', contentType: 'image/jpeg', bytes: mediaBytes('before-cutoff') }, { messageId: 'm5', contentType: 'application/pdf', bytes: mediaBytes('recent', 1_048_600) }],
  };
}
const texts = (h, c) => (h.transcript(c)?.messages ?? []).map((m) => m.text);
test('MSGR-14.24: history voice durationMs uses the shared encrypted attachment metadata in milliseconds', async () => withHarness(async (h) => {
  const s = story(h.clock.now); s.media[2] = { ...s.media[2], contentType: 'audio/mp4', durationMs: 42000, fileName: 'fixture.m4a' };
  const archive = h.archive(s), session = h.session(); await h.run(session, h.decision(session, archive));
  const record = h.store().get('inbox', attachmentRecordId(messageRef('c1', `${peer}:${s.messages[4].timestamp}`)));
  assert.deepEqual([record.files[0].duration, record.files[0].viewOnce, record.files[0].contentType], [42000, false, 'audio/mp4']);
}));
const plaintexts = (a, s) => [...s.messages.filter((m) => m.body).map((m) => m.body), ...s.media.map((m) => m.bytes.subarray(0, 40)), a.archiveKey, a.archiveKey.toString('base64')];
async function withHarness(fn, options) { const h = await historyHarness(options); try { await fn(h); } finally { await h.cleanup(); } }
async function nothingImported(h, s, name) {
  for (const c of ['c1', 'c2', 'c3']) assert.deepEqual(texts(h, c), [], `${name}: no ${c} history`);
  assert.equal(h.recorded.length, 0, `${name}: the history writer was never called`);
  for (const m of s.messages) assert.equal(h.store().get('inbox', attachmentRecordId(messageRef(m.conversationId, `${m.direction === 'outgoing' ? h.ctx.aci : m.senderAci}:${m.timestamp}`))), undefined, `${name}: no media record for ${m.id}`);
  assert.equal(h.record()?.archiveKey ?? null, null, `${name}: no archive key is held`);
}

test('AC1: with consent the whole archive imports: all text of every conversation once, media inside the window, nothing plaintext at rest', async () => withHarness(async (h) => {
  const s = story(h.clock.now), a = h.archive(s), session = h.session();
  await h.run(session, h.decision(session, a));
  assert.deepEqual(h.service.status(), { state: 'done', outcome: 'imported', failure: '' });
  assert.deepEqual(texts(h, 'c1'), [marker('old-text'), marker('before-cutoff'), marker('at-cutoff'), ''], 'every direct text, oldest first, once (m5 has no caption)');
  assert.deepEqual(texts(h, 'c2'), [marker('group')]); assert.deepEqual(texts(h, 'c3'), [marker('note')]);
  const ids = h.transcript('c1').messages.map((m) => m.id);
  assert.deepEqual(ids, [`${peer}:${s.messages[0].timestamp}`, `${peer}:${s.cutoff - 1}`, `${h.ctx.aci}:${s.cutoff}`, `${peer}:${s.messages[4].timestamp}`], '<author aci>:<timestamp>');
  assert.deepEqual(h.transcript('c1').messages.map((m) => m.outgoing), [false, false, true, false]);
  assert.equal(h.chats.activity('c1').at, s.messages[4].timestamp, 'the chat activity moved to its newest message');
  // Media: the stored ciphertext opens, with the recorded part key, to exactly the phone's bytes.
  const rec = h.store().get('inbox', attachmentRecordId(messageRef('c1', `${peer}:${s.messages[4].timestamp}`)));
  assert.equal(rec.state, 'ready'); assert.equal(rec.files.length, 1);
  assert.equal(rec.files[0].key, phonePartKey(a.archiveKey, 3).toString('base64'), 'the part key, never the archive key');
  const sealed = await h.store().getAttachment(storedAttachmentId(rec.files[0].attachmentId));
  assert.deepEqual(peerOpen(Buffer.from(rec.files[0].key, 'base64'), Buffer.alloc(12), sealed), s.media[2].bytes);
  // No plaintext of the archive (text, media, the key) on disk; the relay saw only GETs of ids, the object store only ciphertext.
  assert.deepEqual(await scanForSecrets(h.dir, plaintexts(a, s)), [], 'nothing of the archive is on disk in the clear');
  assert.ok(h.net.calls.every((c) => c.method === 'GET' && !('authorization' in (c.headers ?? {}))), 'only GETs; no Authorization header to the object store');
  const egress = Buffer.from(JSON.stringify(h.net.calls));
  for (const p of plaintexts(a, s)) assert.equal(egress.includes(Buffer.isBuffer(p) ? p : Buffer.from(p)), false, 'no plaintext in any request');
}));

test('AC1 boundary: media at exactly mediaCutoff imports; one millisecond earlier it never downloads and stays unavailable locally', async () => withHarness(async (h) => {
  const s = story(h.clock.now), a = h.archive(s), session = h.session();
  await h.run(session, h.decision(session, a));
  const atCutoff = h.store().get('inbox', attachmentRecordId(messageRef('c1', `${h.ctx.aci}:${s.cutoff}`)));
  assert.equal(atCutoff?.state, 'ready', 'the message AT the cutoff millisecond carries its file');
  assert.equal(h.store().get('inbox', attachmentRecordId(messageRef('c1', `${peer}:${s.cutoff - 1}`))), undefined, 'cutoff - 1 ms: no media record');
  assert.deepEqual(h.requestsFor([a.parts[2].attachmentId]), [], 'the older file was never requested (route or object)');
  assert.equal(await h.store().getAttachment(storedAttachmentId(a.parts[2].attachmentId)), undefined, 'nor stored');
  assert.ok(texts(h, 'c1').includes(marker('before-cutoff')), 'its message text still imports');
  // The producer listed it anyway (a hostile or buggy archive): the window is re-checked here, not trusted.
  assert.equal(JSON.parse(a.manifest).media.some((m) => m.messageId === 'm3'), true);
}));

test('AC2: Start fresh imports nothing and holds no key; the decision timer is cancelled', async () => withHarness(async (h) => {
  const s = story(h.clock.now), session = h.session();
  await h.run(session, h.decision(session, null));
  assert.deepEqual(h.service.status(), { state: 'done', outcome: 'start-fresh', failure: '' });
  await nothingImported(h, s, 'start fresh');
  assert.deepEqual(h.net.calls, [], 'nothing was downloaded');
  assert.equal(h.timers[0].cancelled, true, 'the explicit decision cancelled the wait');
  assert.equal(session.holder.discarded, true); assert.equal(session.channel.closed, true);
}));

test('AC2: the decision timer expiring (the phone\'s Cancel sends nothing) imports nothing; a late envelope is never opened', async () => withHarness(async (h) => {
  const s = story(h.clock.now), a = h.archive(s), session = h.session();
  h.service.accept(session.handoff);
  assert.equal(h.service.status().state, 'waiting');
  assert.equal(h.timers[0].ms, decisionWaitMs);
  h.timers[0].fire();
  await h.settled('timeout handled');
  assert.deepEqual(h.service.status(), { state: 'done', outcome: 'timeout', failure: '' });
  assert.equal(session.holder.discarded, true, 'the link-session key is gone'); assert.equal(session.channel.closed, true);
  session.channel.deliver(h.decision(session, a));
  await h.settled('late frame');
  await nothingImported(h, s, 'timeout'); assert.deepEqual(h.net.calls, []);
}));

test('AC2 rejection: a decision for another account, device or link session, or a malformed one, is refused before any download', async () => {
  for (const [name, overrides] of [['another account', { aci: peer }], ['another device', { deviceId: 3 }], ['another link session', { linkCode: 'C'.repeat(43) }],
    ['startFresh carrying archive fields', 'mixed'], ['not an envelope', 'garbage']]) {
    await withHarness(async (h) => {
      const s = story(h.clock.now), a = h.archive(s), session = h.session();
      const mixed = { v: 1, decision: 'startFresh', aci: h.ctx.aci, deviceId: h.ctx.deviceId, linkCode: h.linked.phone.code, archiveId: a.archiveId };
      const frame = overrides === 'garbage' ? '{"ephemeralPublicKey":"AA=="}' : overrides === 'mixed'
        ? sealDecision(Buffer.from(JSON.stringify(mixed)), session.publicKey) : h.decision(session, a, overrides);
      await h.run(session, frame);
      assert.deepEqual(h.service.status(), { state: 'done', outcome: 'refused', failure: '' }, name);
      assert.deepEqual(h.net.calls, [], `${name}: nothing was downloaded`);
      await nothingImported(h, s, name);
    });
  }
});

test('AC2 expiry: a transfer at expiresAt is refused before any part is downloaded or decrypted; one millisecond before it imports', async () => {
  await withHarness(async (h) => {
    const s = story(h.clock.now), a = h.archive(s), session = h.session();
    h.clock.now = a.expiresAt;
    await h.run(session, h.decision(session, a));
    assert.deepEqual(h.service.status(), { state: 'done', outcome: 'expired', failure: '' });
    assert.deepEqual(h.net.calls, [], 'no route, no object request');
    await nothingImported(h, s, 'expired');
  });
  await withHarness(async (h) => {
    const s = story(h.clock.now), a = h.archive(s), session = h.session();
    h.clock.now = a.expiresAt - 1;
    await h.run(session, h.decision(session, a));
    assert.equal(h.service.status().outcome, 'imported');
  });
});

test('AC2 corrupt archive: a digest or tag mismatch is `decrypt`: nothing imports and the key is disposed', async () => {
  for (const [name, setup] of [['digest mismatch at the object store', (h, a) => h.net.faults.tamper.add(a.parts[3].attachmentId)],
    ['tag mismatch under a matching digest', null], ['tampered index', (h, a) => h.net.faults.tamper.add(a.indexAttachmentId)]]) {
    await withHarness(async (h) => {
      const s = story(h.clock.now), a = h.archive({ ...s, corrupt: setup ? [] : [3] }), session = h.session();
      setup?.(h, a);
      await h.run(session, h.decision(session, a));
      assert.deepEqual(h.service.status(), { state: 'done', outcome: 'decrypt', failure: '' }, name);
      await nothingImported(h, s, name);
      assert.equal(h.record().format, historyFormat);
    });
  }
});

test('AC2 transport: a download failure is `transport`, distinct from decrypt: nothing imports, the sealed key waits, and a retry completes', async () => withHarness(async (h) => {
  const s = story(h.clock.now), a = h.archive(s), session = h.session();
  h.net.faults.route.add(a.indexAttachmentId);
  await h.run(session, h.decision(session, a));
  assert.deepEqual(h.service.status(), { state: 'importing', outcome: '', failure: 'transport' });
  await nothingImported({ ...h, record: () => null }, s, 'transport');
  assert.equal(h.record().archiveKey, a.archiveKey.toString('base64'), 'the one-time key is kept sealed in the store until the import ends');
  h.net.faults.route.clear();
  await h.service.resume();
  assert.equal(h.service.status().outcome, 'imported');
  assert.equal(h.record().archiveKey, null);
}));

test('AC2 interruption: a relaunch mid-archive resumes the authenticated retry, never re-fetches a completed part, and stages no plaintext', async () => withHarness(async (h) => {
  const s = story(h.clock.now), a = h.archive(s), session = h.session();
  h.net.faults.get.add(a.parts[3].attachmentId);
  await h.run(session, h.decision(session, a));
  assert.equal(h.service.status().failure, 'transport');
  assert.equal(h.record().fetched, '1100', 'index, manifest and the first media part are done; the third is missing; the old one is never wanted');
  assert.deepEqual(await scanForSecrets(h.dir, plaintexts(a, s)), [], 'interrupted: nothing of the archive on disk in the clear');
  await h.restart();
  h.net.faults.get.clear();
  const before = h.net.calls.length;
  await h.service.resume();
  await h.settled();
  assert.equal(h.service.status().outcome, 'imported');
  const after = h.net.calls.slice(before);
  assert.deepEqual([...new Set(after.map((c) => c.id))], [a.parts[3].attachmentId], 'only the missing part is fetched again (route + object)');
  assert.deepEqual(after.map((c) => c.username).filter(Boolean), [`${h.ctx.aci}.${h.ctx.deviceId}`], 'over this device\'s authenticated route');
  assert.equal(texts(h, 'c1').length, 4, 'no duplicate rows');
}));

test('AC2 retry without duplicates: an import interrupted AFTER it applied re-applies on retry and adds no duplicate message', async () => withHarness(async (h) => {
  const s = story(h.clock.now), a = h.archive(s), session = h.session();
  let failOnce = true;
  h.faults.put = (ns, id, v) => { if (failOnce && id === 'history-import' && v.state === 'done') { failOnce = false; return true; } return false; };
  await h.run(session, h.decision(session, a));
  assert.equal(h.record().state, 'importing', 'the terminal write never landed (a crash right after apply)');
  await h.restart();
  await h.service.resume();
  assert.equal(h.service.status().outcome, 'imported');
  assert.deepEqual(h.recorded.map((r) => r.fresh), [6, 0], 'the retry DID re-apply every message; the writer found none new');
  assert.deepEqual(texts(h, 'c1'), [marker('old-text'), marker('before-cutoff'), marker('at-cutoff'), ''], 'each message exactly once');
  assert.equal(h.transcript('c2').messages.length, 1); assert.equal(h.transcript('c3').messages.length, 1);
}));

test('AC2 one-time key: disposed after use (record, disk, holder), and a second decision or archive under the session is refused', async () => withHarness(async (h) => {
  const s = story(h.clock.now), a = h.archive(s), session = h.session();
  // The scan can go red: seeded with the key's bytes, it finds them.
  const seeded = await mkdtemp(join(tmpdir(), 'msgr-history-scan-'));
  try {
    await writeFile(join(seeded, 'leak.bin'), Buffer.concat([Buffer.from('x'), a.archiveKey]));
    assert.equal((await scanForSecrets(seeded, [a.archiveKey])).length, 1, 'the scanner finds key bytes when they are there');
  } finally { await rm(seeded, { recursive: true, force: true }); }
  const frame = h.decision(session, a);
  await h.run(session, frame);
  assert.equal(h.service.status().outcome, 'imported');
  assert.equal(h.record().archiveKey, null, 'the record no longer holds the key');
  assert.deepEqual(Object.keys(h.record()), ['format', 'state', 'outcome', 'failure', 'archiveId', 'archiveKey', 'indexAttachmentId', 'indexDigest', 'expiresAt', 'parts', 'fetched']);
  assert.deepEqual(await scanForSecrets(h.dir, [a.archiveKey, a.archiveKey.toString('base64')]), []);
  assert.equal(session.holder.discarded, true, 'the link-session key holder is spent');
  session.channel.deliver(frame);
  const second = h.session(), b = h.archive(story(h.clock.now));
  const calls = h.net.calls.length;
  await h.run(second, h.decision(second, b));
  assert.equal(second.holder.discarded, true); assert.equal(second.channel.closed, true, 'a second hand-off is released unread');
  assert.equal(h.net.calls.length, calls, 'nothing of a second archive is fetched');
  assert.equal(h.record().archiveId, a.archiveId, 'one archive per link');
}));

test('stop() during a pending decision releases the key and settles at once, even when the channel never answers next()', async () => withHarness(async (h) => {
  const s = story(h.clock.now), session = h.session();
  // A channel whose close() leaves a pending next() unanswered: the wipe awaits settled(), so it must not depend on the channel.
  const silent = { address: session.channel.address, closed: false, next: () => new Promise(() => undefined), close() { this.closed = true; } };
  h.service.accept({ ...session.handoff, channel: silent });
  assert.equal(h.service.status().state, 'waiting');
  h.service.stop();
  await h.settled('stopped during the decision wait');
  assert.equal(session.holder.discarded, true); assert.equal(silent.closed, true); assert.equal(h.timers[0].cancelled, true);
  await nothingImported(h, s, 'stopped'); assert.deepEqual(h.net.calls, []);
}));

// MSGR-11.96-DESKTOP (review nits of MSGR-12.8-DESKTOP). The two new constants are read without a named import so the
// pre-fix tree fails these tests one by one instead of failing this whole module at load.
const { markFlushEvery, maxDecisionSkewMs } = await import('../dist/main/history-import.js');

test('MSGR-11.96 R2: a transfer whose expiresAt lies past this clock\'s expiry window is refused before any download, holding no key', async () => {
  const windowMs = expirySeconds * 1000 + (maxDecisionSkewMs ?? 0);
  // The far-future archive is self-consistent (the phone's createdAt a day ahead), so only the decision bound can refuse it.
  for (const [name, ahead] of [['two days ahead', 2 * dayMs], ['one millisecond past the window', windowMs + 1]]) {
    await withHarness(async (h) => {
      const now = h.clock.now, s = story(now), a = h.archive({ ...s, createdAt: now + ahead - expirySeconds * 1000 }), session = h.session();
      assert.equal(a.expiresAt, now + ahead);
      await h.run(session, h.decision(session, a));
      assert.deepEqual(h.service.status(), { state: 'done', outcome: 'refused', failure: '' }, `${name}: refused (binding class), not expired`);
      assert.deepEqual(h.net.calls, [], `${name}: no route, no object request`);
      await nothingImported(h, s, name);
      assert.deepEqual(await scanForSecrets(h.dir, [a.archiveKey, a.archiveKey.toString('base64')]), [], `${name}: the archive key never reached the store`);
    });
  }
  // Positive control: exactly at the window's edge (the phone's clock ahead by the allowed skew) it imports.
  await withHarness(async (h) => {
    const now = h.clock.now, s = story(now), a = h.archive({ ...s, createdAt: now + (maxDecisionSkewMs ?? 0) }), session = h.session();
    assert.equal(a.expiresAt, now + windowMs);
    await h.run(session, h.decision(session, a));
    assert.equal(h.service.status().outcome, 'imported');
  });
});

/** An archive of `n` parts: the manifest + n - 1 small media files, every message inside the window. */
function manyParts(now, n) {
  const messages = [], media = [];
  for (let i = 1; i < n; i++) {
    messages.push({ conversationId: 'c1', direction: 'incoming', id: `m${i}`, senderAci: peer, timestamp: now - i * 1000 });
    media.push({ messageId: `m${i}`, contentType: 'image/jpeg', bytes: mediaBytes(`many-${i}`, 64) });
  }
  return { conversations: [{ id: 'c1', kind: 'direct', peerAci: peer, title: 'Ana' }], messages, media };
}

test('MSGR-11.96 R4: the fetched-part bitmap is persisted in batches, not one whole-record rewrite per part; a transport failure still persists every finished part', async () => {
  const n = 40, every = markFlushEvery ?? 1;
  await withHarness(async (h) => {
    let puts = 0;
    h.faults.put = (_ns, id) => { if (id === 'history-import') puts += 1; return false; };
    const a = h.archive(manyParts(h.clock.now, n)), session = h.session();
    await h.run(session, h.decision(session, a));
    assert.equal(h.service.status().outcome, 'imported');
    assert.equal(a.parts.length, n);
    // importing + index + one per batch + the final partial batch + the terminal record
    assert.ok(puts <= Math.ceil(n / every) + 3 && puts < n / 4, `${puts} progress-record writes for ${n} parts (one per part before the fix: ${n + 3})`);
    assert.ok(every > 1 && every < n / 2, 'a batch flushes several parts at once, and more than once over this archive');
  });
  await withHarness(async (h) => {
    const a = h.archive(manyParts(h.clock.now, n)), session = h.session();
    h.net.faults.get.add(a.parts[25].attachmentId);
    await h.run(session, h.decision(session, a));
    assert.equal(h.service.status().failure, 'transport');
    assert.equal(h.record().fetched, `${'1'.repeat(25)}${'0'.repeat(n - 25)}`, 'every part finished before the failure is recorded, mid-batch');
    await h.restart();
    h.net.faults.get.clear();
    const before = h.net.calls.length;
    await h.service.resume();
    assert.equal(h.service.status().outcome, 'imported');
    assert.equal(new Set(h.net.calls.slice(before).map((c) => c.id)).size, n - 25, 'only the unfinished parts are fetched again');
  });
});

test('MSGR-11.96 R5: resume() calls that pile up while a run is queued share it: the manifest is read and decrypted once, and a later resume still runs', async () => withHarness(async (h) => {
  const s = story(h.clock.now), a = h.archive(s), session = h.session();
  h.net.faults.get.add(a.parts[3].attachmentId);
  await h.run(session, h.decision(session, a));
  assert.equal(h.service.status().failure, 'transport');
  const manifestId = storedAttachmentId(a.parts[0].attachmentId), manifestReads = () => h.reads.filter((id) => id === manifestId).length;
  const start = manifestReads();
  // One received envelope's worth of resumes (delivery's received + connected ports) before the queued run starts.
  await within(Promise.all([1, 2, 3, 4, 5].map(() => h.service.resume())), 'five resumes', 60000);
  assert.equal(manifestReads() - start, 1, 'the five resumes ran the import once');
  assert.equal(h.service.status().failure, 'transport', 'the media part is still unreachable');
  h.net.faults.get.clear();
  await within(h.service.resume(), 'a resume after the shared run', 60000);
  assert.equal(manifestReads() - start, 2, 'a resume after that run finished starts a fresh run');
  assert.equal(h.service.status().outcome, 'imported');
}));

test('AC2 initial state first: an accepted transfer waits until the initial state applied, then imports', async () => withHarness(async (h) => {
  const s = story(h.clock.now), a = h.archive(s), session = h.session();
  await h.run(session, h.decision(session, a));
  assert.deepEqual(h.service.status(), { state: 'importing', outcome: '', failure: '' });
  assert.deepEqual(h.net.calls, [], 'nothing is downloaded before the initial state applied');
  h.flags.applied = true;
  await h.service.resume();
  assert.equal(h.service.status().outcome, 'imported');
}, { applied: false }));
