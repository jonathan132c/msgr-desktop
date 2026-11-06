// MSGR-14.22-DESKTOP: the messages and sync fixtures' cleanup settles every in-flight store write BEFORE it closes the store
// and removes its directory (the late write that raced the removal failed compose-ui / attachments-ui with ENOTEMPTY under
// host load). Each case provokes the race deterministically: a production store put (the account sync applying a phone
// privacySync, pushed without waiting) is held at the sync harness's put seam (holdPut) and released only after cleanup
// began. Then cleanup resolves (no ENOTEMPTY), the store directory is gone, and the held put itself landed: pre-fix the store
// was closed first, so the released put was refused (fixtures/cleanup/prefix-red.mjs, MSGR_CLEANUP_SETTLE=off, retained/).
// Every wait is on a signal of its own (the held put entered, cleanup's promise, the put's outcome), bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { pairedHarness } from './fixtures/account-sync/harness.mjs';
import { events } from './fixtures/account-sync/phone.mjs';
import { messagesFixture } from './fixtures/messages/harness.mjs';
import { within } from './fixtures/unlink/harness.mjs';

const bound = 90_000;

/** Holds a production put in flight, starts `cleanup`, releases the put, and reports what cleanup and the put did. */
async function raceCleanup(h, cleanup) {
  const frames = await h.phoneFrames([events.privacySync(h.clock.now + 1, { readReceipts: true, typingIndicators: false })]);
  const hold = h.holdPut();
  h.push(frames);
  const held = await within(hold.entered, 'the account sync\'s store put is held in flight', bound);
  const cleaning = cleanup();
  hold.release();
  let error = null;
  try { await within(cleaning, 'cleanup resolved', bound); } catch (e) { error = e; }
  const outcome = await within(hold.outcome, 'the released put settled at the store', bound);
  return { held, error, outcome };
}

async function assertSettled({ held, error, outcome }, dir) {
  assert.ok(typeof held.ns === 'string' && typeof held.id === 'string', 'a real store put was held');
  assert.notEqual(error?.code, 'ENOTEMPTY', 'cleanup did not fail with ENOTEMPTY');
  assert.equal(error, null, `cleanup resolved without an error (${error?.message ?? ''})`);
  await assert.rejects(access(dir), { code: 'ENOENT' }, 'the store directory no longer exists');
  assert.equal(outcome.ok, true, `pre-fix red anchor: the held put released after cleanup began landed (${outcome.error?.message ?? 'ok'}), it was not refused by a store already closed`);
}

test('MSGR-14.22 AC1 messages fixture: a store put still in flight when cleanup begins is settled before the store directory is removed', async () => {
  const f = await messagesFixture();
  const dir = f.h.linked.s.dir;
  let raced = null;
  try { raced = await raceCleanup(f.h, () => f.cleanup()); } finally { if (!raced) await f.cleanup().catch(() => undefined); }
  await assertSettled(raced, dir);
});

test('MSGR-14.22 AC1 sync fixture: a store put still in flight when cleanup begins is settled before the store directory is removed', async () => {
  const h = await pairedHarness();
  const dir = h.linked.s.dir;
  let raced = null;
  try { raced = await raceCleanup(h, () => h.cleanup()); } finally { if (!raced) await h.cleanup().catch(() => undefined); }
  await assertSettled(raced, dir);
});
