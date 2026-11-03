// MSGR-14.20-DESKTOP AC2/AC3: attachments.thumbnail through the PRODUCTION dispatcher and attachments-boundary.ts over the real
// attachment path (fixtures/attachments/harness.mjs), guarded by the production media protection: hidden ALONE, locked ALONE
// and unlinked ALONE each answer `protected` with no pixels; the explicit unlink and the idle-timer expiry (the production
// unlink service + idle clock over a real store, fixtures/unlink/harness.mjs) are separate tests, both ending protected.
import test from 'node:test';
import assert from 'node:assert/strict';
import { attachmentsBoundary } from '../dist/main/attachments-boundary.js';
import { createMediaProtection } from '../dist/main/media-protection.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { alice, entrypoint } from './fixtures/messages/harness.mjs';
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';
import { pngFixture } from './fixtures/attachments/exif-fixtures.mjs';
import { unlinkHarness } from './fixtures/unlink/harness.mjs';

const protectedAnswer = { schemaVersion: 1, state: 'protected', width: 0, height: 0, rgba: '' };

/** A received, downloaded PNG in Alice's chat; its message ref. */
async function receivedImage(a) {
  const a1 = a.f.device(alice, 1);
  await a.f.pairWith(a1);
  await a.f.deliver([await a.f.frame(a1, a.peerUpload(pngFixture(), { fileName: 'p.png', contentType: 'image/png', timestamp: a.h.clock.now - 100 }))]);
  await a.settled('downloaded');
  const [row] = await a.transcript('Alice Liddell');
  return row.messageRef;
}

test('the reviewed schema: an opaque message ref in; a state and, only when ready, the thumbnail size and its RGBA (base64) out', () => {
  assert.deepEqual(capabilities['attachments.thumbnail'], { request: { messageRef: 'string' },
    response: { schemaVersion: 'number', state: 'string', width: 'number', height: 'number', rgba: 'string' } });
});

test('shown, unlocked, linked: a ready image answers its thumbnail pixels; a non-image file answers none (no pixels)', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await receivedImage(a), t = await a.call('attachments.thumbnail', { messageRef: ref });
    assert.deepEqual([t.state, t.width, t.height, Buffer.from(t.rgba, 'base64').length], ['ready', 8, 4, 8 * 4 * 4]);
    const a1 = a.f.device(alice, 1);
    await a.f.deliver([await a.f.frame(a1, a.peerUpload(Buffer.from('%PDF-1.7 text'), { fileName: 'n.pdf', timestamp: a.h.clock.now - 50 }))]);
    await a.settled('pdf');
    const pdf = (await a.transcript('Alice Liddell')).find((r) => r.fileLabel === 'n.pdf');
    assert.deepEqual(await a.call('attachments.thumbnail', { messageRef: pdf.messageRef }), { schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '' });
    assert.deepEqual(await a.call('attachments.thumbnail', { messageRef: '' }), { schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '' }, 'the protection-only form');
  } finally { await a.cleanup(); }
});

for (const [condition, apply, lift] of [
  ['hidden (minimized)', (a) => a.protection.windowHidden(true), (a) => a.protection.windowHidden(false)],
  ['locked (lock-screen)', (a) => a.protection.screenLocked(true), (a) => a.protection.screenLocked(false)]]) {
  test(`${condition} ALONE: the thumbnail answer is protected with no pixel field; lifting it answers the pixels again`, async () => {
    const a = await attachmentsFixture();
    try {
      const ref = await receivedImage(a);
      apply(a);
      assert.deepEqual(await a.call('attachments.thumbnail', { messageRef: ref }), protectedAnswer);
      assert.deepEqual(await a.call('attachments.thumbnail', { messageRef: '' }), protectedAnswer, 'the protection-only form says so too');
      lift(a);
      assert.equal((await a.call('attachments.thumbnail', { messageRef: ref })).state, 'ready');
    } finally { await a.cleanup(); }
  });
}

test('unlinked ALONE (the store closed, as the one wipe closes it first): protected, and nothing is read', async () => {
  let linked = true;
  const a = await attachmentsFixture();
  try {
    const ref = await receivedImage(a);
    const handlers = { ...a.handlers, ...attachmentsBoundary(() => a.attachments, () => createMediaProtection({ linked: () => linked }, { hidden: false })) };
    const call = (payload) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel: 'attachments.thumbnail', payload });
    assert.equal((await call({ messageRef: ref })).state, 'ready');
    linked = false;
    assert.deepEqual(await call({ messageRef: ref }), protectedAnswer);
  } finally { await a.cleanup(); }
});

test('refused whole: a malformed ref, and a ref that is not a live message of a listed chat (deleted), never reach the store', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await receivedImage(a);
    for (const messageRef of ['../x', 'F'.repeat(32), 'a'.repeat(31)]) await assert.rejects(a.call('attachments.thumbnail', { messageRef }), /capability refused/, messageRef);
    await assert.rejects(a.call('attachments.thumbnail', { messageRef: 'f'.repeat(32) }), /capability refused/, 'unknown message');
    await assert.rejects(a.call('attachments.thumbnail', { messageRef: ref, extra: 1 }), /capability refused/);
  } finally { await a.cleanup(); }
});

test('explicit unlink (Unlink this computer, confirmed): the production unlink service wipes and the protection answers protected at once', async () => {
  const u = await unlinkHarness();
  try {
    const p = createMediaProtection({ linked: () => u.link().context().state === 'ready-for-initial-sync' }, { hidden: false });
    assert.equal(p.revealAllowed(), true);
    assert.equal(await u.service.confirmUnlink(), 'unlinked');
    await u.service.settled();
    assert.deepEqual([p.revealAllowed(), p.reasons().unlinked, u.steps.includes('closeStore')], [false, true, true]);
  } finally { await u.cleanup(); }
});

test('timer-driven idle expiry (day 45 on the controlled idle clock): the same wipe, and the protection answers protected', async () => {
  const day = 86_400_000, clock = { wall: 1_800_000_000_000, mono: 1000 };
  const u = await unlinkHarness({ idle: clock });
  try {
    const p = createMediaProtection({ linked: () => u.link().context().state === 'ready-for-initial-sync' }, { hidden: false });
    await u.idle.recordUse();
    assert.equal(p.revealAllowed(), true);
    clock.wall += 45 * day + 1; clock.mono += 45 * day + 1;
    await u.idle.check();
    await u.service.settled();
    assert.deepEqual([p.revealAllowed(), p.reasons().unlinked, u.deletes.length], [false, true, 0], 'expired: protected, nothing sent');
  } finally { await u.cleanup(); }
});
