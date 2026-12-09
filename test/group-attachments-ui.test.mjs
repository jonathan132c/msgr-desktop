// MSGR-6.13-DESKTOP through the production UI: the verbatim ui.js + chats.js + search.js + transcript.js + compose.js + viewer.js
// in one vm context (fixtures/search/search-ui.mjs `composer: true, viewer: true`, with its File / DataTransfer / clipboard / FileReader
// fakes), answered through the production dispatcher by the REAL attachment and message path (fixtures/attachments/harness.mjs). The
// renderer has no file or network authority: a picked file is read by the main process; a dropped or pasted one only through
// FileReader, relayed as base64. Each wait is on the effect's own signal: #composer data-attachments per answered attachment send,
// #transcript data-load per load, #viewer data step per step. Pre-fix red run: test/fixtures/attachments/retained/msgr-6-13-prefix-red.log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { IdentityKeyPair } from '@signalapp/libsignal-client';
import { bob } from './fixtures/messages/harness.mjs';
import { peerDevice, textDoc } from './fixtures/messages/peers.mjs';
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';
import { groupSend, iosShaped, memberHandsOff } from './fixtures/attachments/group-peer.mjs';
import { jpegFixture, jpegLevels, jpegRgb } from './fixtures/attachments/exif-fixtures.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';

const GROUP = 'Book club';
const posts = (a) => a.routeCalls.filter((c) => c.method === 'POST').length;
const objectPuts = (a) => a.store.calls.filter((c) => c.method === 'PUT').length;
const accepted = (a) => a.f.groupPuts().filter((p) => p.status === 200);
const painted = (c) => c !== null && c.parentNode !== null && c.bitmap !== null && c.bitmap.some((v) => v !== 0);

/** Teardown waits on the renderer's own signal first: every bridge call it made has been answered, so no write lands during cleanup. */
async function teardown(a) { try { await a.view?.idle(); } finally { await a.cleanup(); } }
/** The composer UI over the attachments fixture, the group chat open. */
async function ui(a, options = { composer: true }) {
  const view = await loadSearchUi(a, options);
  a.view = view;
  assert.ok(view.composeLoaded);
  await view.rendered(1);
  const node = view.by('composer'), t = view.by('transcript'), note = view.by('composer-note'), attach = view.by('composer-attach');
  const open = async (title) => {
    const row = view.row(title), load = Number(t.dataset.load ?? 0);
    assert.ok(row, `${title} is listed`);
    row.click();
    await view.until(() => Number(t.dataset.load ?? 0) > load, `${title} transcript opened`);
    await view.until(() => node.dataset.draft === row.dataset.ref, `${title} draft restored`);
  };
  const answered = (n) => view.until(() => node.dataset.attachments === String(n), `attachment ${n} answered`);
  const used = (channel) => view.calls.filter((c) => c.channel === channel);
  return { view, node, t, note, attach, open, answered, used };
}

/** Linked, Book club with Alice (two devices: the first batch is refused 409 and corrected) and Bob as active members. */
const fixture = (options) => attachmentsFixture({ aliceInGroup: true, ...options });

for (const input of ['picker', 'drop', 'paste']) {
  test(`MSGR-6.13 AC1 ${input}: in a group chat the composer uploads ONCE and ONE accepted group batch goes`, async () => {
    const a = await fixture();
    try {
      const c = await ui(a);
      await c.open(GROUP);
      assert.equal(c.attach.disabled, false, 'Add attachment is offered in a group chat');
      const image = jpegFixture();
      let dropped = null;
      if (input === 'picker') {
        const path = a.userFile('group-photo.jpg'); await writeFile(path, image); a.dialogs.pickPath = path;
        c.attach.click();
      } else if (input === 'drop') dropped = c.view.drop(c.view.by('transcript'), [c.view.file('plan.jpg', 'image/jpeg', image)]);
      else dropped = c.view.paste([c.view.file('image.jpg', 'image/jpeg', image)]);
      if (dropped) assert.equal(dropped.defaultPrevented, true, 'the file was taken, not navigated to or pasted as text');
      await c.answered(1); await a.settled(`${input} sent to the group`);
      assert.deepEqual([c.node.dataset.attachState, c.note.hidden], ['queued', true], 'pre-fix red anchor: the composer said "Can\'t send attachments to this chat."');
      if (input === 'picker') {
        assert.deepEqual(c.used('attachments.pick').map((x) => JSON.parse(x.payload)), [{ chatRef: await a.f.ref(GROUP), caption: '' }]);
        assert.equal(c.view.reads.length, 0, 'no file was read by the renderer');
      } else assert.deepEqual([c.used('attachments.begin').length, c.used('attachments.append').length, c.used('attachments.send').length], [1, 1, 1]);
      assert.deepEqual([posts(a), objectPuts(a), accepted(a).length], [1, 1, 1], 'one upload, one accepted batch, even though the relay refused the first (409)');
      assert.deepEqual(a.f.groupPuts().map((p) => p.status), [409, 200]);
    } finally { await teardown(a); }
  });
}

test('MSGR-6.13 AC2 a group image received from iOS is a painted thumbnail in the group transcript, and a trusted click opens the viewer on its pixels', async () => {
  const a = await attachmentsFixture();
  try {
    const c = await ui(a, { composer: true, viewer: true });
    const b = await memberHandsOff(a);
    await groupSend(a, b, iosShaped(a, jpegFixture(), { timestamp: a.h.clock.now - 100 }));
    await a.settled('group image applied');
    await c.open(GROUP);
    // The file block by class, not by index: an incoming group bubble leads with MSGR-6.11's div.msg-author.
    const thumbOf = (m) => { const box = (m.className === 'msg-own' ? m : m.children[0]).children.find((x) => x.className === 'msg-file'); return box ? box.children.find((x) => x.className === 'msg-thumb') ?? null : null; };
    const thumbs = () => c.t.children.map(thumbOf).filter((x) => x !== null);
    await c.view.until(() => thumbs().filter(painted).length === 1, 'the group image\'s thumbnail painted');
    assert.equal(c.t.children.length, 1, 'one row: the group\'s own transcript');
    const steps = () => c.view.signals.viewer.length, before = steps();
    thumbs()[0].dispatch('click', { isTrusted: true });
    await c.view.until(() => steps() > before, 'the viewer stepped');
    const step = c.view.signals.viewer[before], canvas = c.view.by('viewer-canvas');
    assert.deepEqual([step.state, step.open, canvas.width, canvas.height, c.view.by('viewer').hidden], ['shown', true, 16, 16, false]);
    const px = (x, y) => [...canvas.bitmap.slice((y * 16 + x) * 4, (y * 16 + x) * 4 + 4)];
    for (const [i, [x, y]] of [[0, 0], [15, 0], [0, 15], [15, 15]].entries()) assert.deepEqual(px(x, y), [...jpegRgb(jpegLevels.y[i]), 255], `block ${i}`);
  } finally { await teardown(a); }
});

test('MSGR-6.13 a group attachment held by a changed safety number says so in the composer in the GROUP wording, never the direct chat\'s', async () => {
  const a = await attachmentsFixture({ safety: true });
  try {
    const ref = await a.f.ref(GROUP);
    await a.relay(ref, 'first.jpg', 'image/jpeg', jpegFixture());
    await a.settled('Bob pinned by the hand-off');
    const pinned = a.h.store().get('inbox', `peer-identity/${bob}`)?.value;
    await a.h.phoneSends([{ v: 1, kind: 'verifySync', timestamp: a.h.clock.now, peerAci: bob, identityKey: pinned }]); await a.settled('Bob verified');
    const fresh = peerDevice({ aci: bob, deviceId: 1, identity: Buffer.from(IdentityKeyPair.generate().serialize()), registrationId: 8101 });
    a.f.accounts.set(bob, [fresh]);
    await a.f.pairWith(fresh);
    await a.f.deliver([await a.f.frame(fresh, textDoc(a.h.clock.now, 'bob under a new key'))]);
    a.h.clock.now += 1000;
    const c = await ui(a);
    await c.open(GROUP);
    const path = a.userFile('held.jpg'); await writeFile(path, jpegFixture()); a.dialogs.pickPath = path;
    c.attach.click();
    await c.answered(1);
    assert.equal(c.node.dataset.attachState, 'held');
    assert.equal(c.note.hidden, false);
    assert.match(c.note.textContent, /^Attachment not sent yet: the safety number of someone in this group changed\./);
    assert.match(c.note.textContent, /Open your chat with them/);
    assert.doesNotMatch(c.note.textContent, /with this contact/, 'never the direct-chat wording a group\'s Details cannot answer (test/safety-ui.test.mjs keeps the direct wording)');
  } finally { await teardown(a); }
});
