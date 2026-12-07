// MSGR-14.10-DESKTOP through the production UI: the verbatim ui.js + chats.js + search.js + transcript.js + compose.js in one vm
// context (fixtures/chats/chats-ui.mjs `composer: true` with its File / DataTransfer / clipboard / FileReader fakes), answered
// through the production dispatcher by the REAL attachment + message path (fixtures/attachments/harness.mjs). The renderer has
// no file or network authority: a picked file is read by the main process; a dropped or pasted one only through FileReader,
// relayed as base64. Each wait is on the effect's own signal: #composer data-attachments per answered attachment send,
// #transcript data-refreshed per re-derive that changed what shows, data-saves-files per answered Save.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { alice, bob } from './fixtures/messages/harness.mjs';
import { attachmentsFixture, cap, plaintextOf } from './fixtures/attachments/harness.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';
import { chunkSnapshot } from './fixtures/sync/phone.mjs';

const ALICE = 'Alice Liddell', BOB = 'Bob', size = 3 * 1_048_576 + 100;
async function ui(a) {
  const view = await loadSearchUi(a, { composer: true });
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
  /** One re-derive of the open chat after the main process changed it (a send, a download), waited on data-refreshed. */
  const refreshed = async (name) => {
    const before = Number(t.dataset.refreshed ?? 0);
    for (let i = 0; i < 5 && Number(t.dataset.refreshed ?? 0) === before; i++) {
      await view.until(() => view.timers.length > 0, `${name}: poll armed`); view.tick();
      await view.until(() => view.timers.length > 0 || Number(t.dataset.refreshed ?? 0) > before, `${name}: poll answered`);
    }
    await view.until(() => Number(t.dataset.refreshed ?? 0) > before, name);
  };
  /** What an attachment bubble shows: the file block's name, size, state line and which buttons are visible. */
  const fileRow = (n) => { const box = (n.className === 'msg-own' ? n : n.children[0]).children[2], [name, sz, state, save, retry] = box.children;
    return { name: name.textContent, size: sz.textContent, state: state.textContent, save: !save.hidden, retry: !retry.hidden, saveButton: save, retryButton: retry }; };
  return { view, node, t, note, attach, open, answered, used, refreshed, fileRow };
}

test('Add attachment: enabled once a chat is open; the MAIN process shows the picker; the row then shows the file, "Sent" and Save', async () => {
  const a = await attachmentsFixture();
  try {
    const c = await ui(a);
    assert.equal(c.attach.disabled, true, 'no chat open: nothing to attach to');
    await c.open(ALICE);
    assert.equal(c.attach.disabled, false);
    const plain = plaintextOf(size), path = a.userFile('lease.pdf');
    await writeFile(path, plain); a.dialogs.pickPath = path;
    c.attach.click();
    await c.answered(1); await a.settled('picked');
    assert.deepEqual(c.used('attachments.pick').map((x) => JSON.parse(x.payload)), [{ chatRef: await a.f.ref(ALICE), caption: '' }]);
    assert.deepEqual([c.node.dataset.attachState, c.note.hidden, c.view.reads.length], ['queued', true, 0], 'no file was read by the renderer');
    const [got] = await a.peerReceives(a.f.device(alice, 1));
    assert.ok(got.plaintext.equals(plain));
    await c.refreshed('sent row shown');
    const row = c.fileRow(c.t.children.at(-1));
    assert.deepEqual([row.name, row.size, row.state, row.save, row.retry], ['lease.pdf', '3.0 MB', 'Sent', true, false]);
  } finally { await a.cleanup(); }
});

test('drag and drop: a file dropped on the conversation is read only by FileReader, relayed in 3 MiB base64 slices and opens at Alice; elsewhere it never navigates or sends', async () => {
  const a = await attachmentsFixture();
  try {
    const c = await ui(a);
    await c.open(ALICE);
    const outside = c.view.drop(c.view.by('chat-rows'), [c.view.file('x.pdf', 'application/pdf', plaintextOf(10))]);
    assert.equal(outside.defaultPrevented, true, 'a file dropped outside the conversation does not navigate the window');
    assert.equal(c.used('attachments.begin').length, 0, 'and sends nothing');
    const plain = plaintextOf(size), dropped = c.view.drop(c.view.by('transcript'), [c.view.file('plan.pdf', 'application/pdf', plain)]);
    assert.equal(dropped.defaultPrevented, true);
    await c.answered(1); await a.settled('dropped');
    assert.deepEqual(c.view.reads.map((r) => [r.start, r.size]), [[0, 3 * 1_048_576], [3 * 1_048_576, 100]]);
    assert.deepEqual([c.used('attachments.begin').length, c.used('attachments.append').length, c.used('attachments.send').length], [1, 2, 1]);
    const [got] = await a.peerReceives(a.f.device(alice, 1));
    assert.ok(got.plaintext.equals(plain));
    assert.equal(got.doc.attachments[0].fileName, 'plan.pdf');
  } finally { await a.cleanup(); }
});

test('paste: a pasted image is sent the same way; a paste without a file is left to the field', async () => {
  const a = await attachmentsFixture();
  try {
    const c = await ui(a);
    await c.open(ALICE);
    assert.equal(c.view.paste([]).defaultPrevented, false, 'text paste untouched');
    const plain = plaintextOf(4000), pasted = c.view.paste([c.view.file('image.png', 'image/png', plain)]);
    assert.equal(pasted.defaultPrevented, true);
    // Taken at once, visibly: while it relays and uploads the note says so (Send and Add attachment are disabled meanwhile).
    assert.deepEqual([c.node.dataset.attachState, c.note.hidden, c.note.textContent, c.attach.disabled], ['sending', false, 'Sending the attachment…', true]);
    await c.answered(1); await a.settled('pasted');
    assert.deepEqual([c.node.dataset.attachState, c.note.hidden], ['queued', true], 'the note clears once it was sent');
    const [got] = await a.peerReceives(a.f.device(alice, 1));
    assert.deepEqual([got.plaintext.equals(plain), got.doc.attachments[0].contentType], [true, 'image/png']);
  } finally { await a.cleanup(); }
});

test('a file over the sealed 100 MiB cap is refused cleanly: said in the composer note, no byte read or relayed, nothing uploaded', async () => {
  const a = await attachmentsFixture();
  try {
    const c = await ui(a);
    await c.open(ALICE);
    c.view.drop(c.view.by('transcript'), [c.view.file('huge.bin', 'application/octet-stream', Buffer.alloc(cap - 1600 + 1))]);
    await c.answered(1);
    assert.deepEqual([c.node.dataset.attachState, c.note.hidden, c.note.textContent], ['too-large', false, 'This file is too large. Attachments can be up to 100 MB.']);
    assert.deepEqual([c.view.reads.length, c.used('attachments.append').length, a.routeCalls.length, a.store.calls.length], [0, 0, 0, 0]);
  } finally { await a.cleanup(); }
});

test('a failed picker upload is said without the Send retry hint: nothing staged is left to retry, so Send stays disabled', async () => {
  const a = await attachmentsFixture();
  try {
    const c = await ui(a);
    await c.open(ALICE);
    const path = a.userFile('p.png'); await writeFile(path, plaintextOf(2048)); a.dialogs.pickPath = path;
    a.store.faults.put.push('refuse');
    c.attach.click();
    await c.answered(1);
    assert.deepEqual([c.node.dataset.attachState, c.note.textContent], ['failed', "Couldn't send the attachment. Try again."]);
    assert.equal(c.view.by('composer-send').disabled, true, 'an empty field: Send has nothing to send');
    // With text typed, Send sends only the text: no orphan retry of the dropped picker upload is attempted.
    const field = c.view.by('composer-field');
    field.value = 'just text'; field.dispatch('input');
    c.view.by('composer-send').click();
    await c.view.until(() => c.node.dataset.sends === '1', 'text send answered');
    await a.settled('text only');
    assert.deepEqual([c.used('attachments.send').length, c.used('messages.send').length], [0, 1]);
  } finally { await a.cleanup(); }
});

test('a failed upload is said and Send retries exactly that staged file over the network', async () => {
  const a = await attachmentsFixture();
  try {
    const c = await ui(a);
    await c.open(ALICE);
    a.store.faults.put.push('refuse');
    c.view.paste([c.view.file('r.png', 'image/png', plaintextOf(2048))]);
    await c.answered(1);
    assert.deepEqual([c.node.dataset.attachState, c.note.textContent], ['failed', "Couldn't send the attachment. Select Send to try again."]);
    const send = c.view.by('composer-send');
    assert.equal(send.disabled, false, 'Send offers the retry');
    send.click();
    await c.answered(2); await a.settled('retried');
    assert.deepEqual([c.node.dataset.attachState, c.note.hidden, c.used('attachments.begin').length, c.used('attachments.send').length], ['queued', true, 1, 2]);
    assert.equal(a.store.calls.filter((x) => x.method === 'PUT').length, 2, 'the retry re-issued the upload');
  } finally { await a.cleanup(); }
});

test('Send with text in the field still retries the failed upload (and sends the text): the attachment is never silently left unsent', async () => {
  const a = await attachmentsFixture();
  try {
    const c = await ui(a);
    await c.open(ALICE);
    a.store.faults.put.push('refuse');
    c.view.paste([c.view.file('r.png', 'image/png', plaintextOf(2048))]);
    await c.answered(1);
    const field = c.view.by('composer-field');
    field.value = 'and the photo'; field.dispatch('input');
    c.view.by('composer-send').click();
    await c.answered(2);
    await c.view.until(() => c.node.dataset.sends === '1', 'text send answered');
    await a.settled('retried with text');
    assert.deepEqual([c.used('attachments.send').length, c.used('messages.send').length, c.node.dataset.attachState], [2, 1, 'queued']);
    assert.equal(a.store.calls.filter((x) => x.method === 'PUT').length, 2, 'the upload went out again');
  } finally { await a.cleanup(); }
});

test('two failed uploads both stay retryable: Send retries each of them', async () => {
  const a = await attachmentsFixture();
  try {
    const c = await ui(a);
    await c.open(ALICE);
    a.store.faults.put.push('refuse', 'refuse');
    c.view.paste([c.view.file('one.png', 'image/png', plaintextOf(2048)), c.view.file('two.png', 'image/png', plaintextOf(3000))]);
    await c.answered(2);
    assert.equal(c.node.dataset.attachState, 'failed');
    c.view.by('composer-send').click();
    await c.answered(4); await a.settled('both retried');
    assert.deepEqual([c.used('attachments.send').length, a.store.calls.filter((x) => x.method === 'PUT').length, c.note.hidden], [4, 4, true]);
    const got = await a.peerReceives(a.f.device(alice, 1));
    assert.deepEqual(got.map((g) => g.doc.attachments[0].fileName).sort(), ['one.png', 'two.png']);
  } finally { await a.cleanup(); }
});

test('a third file while two failed uploads wait is refused with a note; both retries are kept and Send retries both', async () => {
  const a = await attachmentsFixture();
  try {
    const c = await ui(a);
    await c.open(ALICE);
    a.store.faults.put.push('refuse', 'refuse');
    c.view.paste([c.view.file('one.png', 'image/png', plaintextOf(2048)), c.view.file('two.png', 'image/png', plaintextOf(3000))]);
    await c.answered(2);
    c.view.drop(c.view.by('transcript'), [c.view.file('three.png', 'image/png', plaintextOf(4000))]);
    await c.answered(3);
    assert.deepEqual([c.node.dataset.attachState, c.note.hidden, c.note.textContent],
      ['unavailable', false, "Couldn't add the file now. If attachments are waiting, select Send to retry them first."]);
    assert.equal(c.used('attachments.append').length, 2, 'the refused file was never relayed');
    c.view.by('composer-send').click();
    await c.answered(5); await a.settled('both retried');
    assert.deepEqual([c.node.dataset.attachState, c.note.hidden, a.store.calls.filter((x) => x.method === 'PUT').length], ['queued', true, 4]);
    const got = await a.peerReceives(a.f.device(alice, 1));
    assert.deepEqual(got.map((g) => g.doc.attachments[0].fileName).sort(), ['one.png', 'two.png']);
  } finally { await a.cleanup(); }
});

/** Add an accepted second direct chat through a NEWER phone snapshot, preserving the fixture's own group membership. */
async function addBobChat(a) {
  const { contacts, groups, conversations, settings, applied } = a.h.store().get('profile', 'linked-state');
  const state = { v: 1, contacts, groups, conversations: [...conversations, { id: 'conv-bob', kind: 'direct', recipientAci: bob, title: BOB,
    timerSeconds: 0, pinned: false, blocked: false, requestState: 'accepted' }], settings };
  await a.h.deliver(await a.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state), 'utf8'), { timestamp: applied.timestamp + 1 })));
  await a.settled('Bob chat synced');
  return a.f.ref(BOB);
}

/** The actual input paths: drop/paste relay via FileReader; picker delegates the dialog and readPicked to main. */
async function addFile(a, c, input, file) {
  if (input === 'picker') {
    const path = a.userFile(file.name);
    await writeFile(path, file.bytes); a.dialogs.pickPath = path;
    c.attach.click();
  } else {
    const files = [c.view.file(file.name, 'application/pdf', file.bytes)];
    const event = input === 'drop' ? c.view.drop(c.view.by('transcript'), files) : c.view.paste(files);
    assert.equal(event.defaultPrevented, true);
  }
}

// MSGR-14.21-DESKTOP: each input continues from refusal through recovery in the SAME fixture. The two failed uploads must
// keep their exact staged refs and bytes, even while another chat cannot add a file. Every asynchronous assertion follows
// an answered attachment, transcript/draft signal, or the production services' settled() promises (no fixed sleeps).
for (const input of ['drop', 'paste', 'picker']) test(`MSGR-14.21 ${input}: other-chat refusal and retry recovery`, async () => {
  const a = await attachmentsFixture();
  try {
    const chatB = await addBobChat(a), c = await ui(a), chatA = await a.f.ref(ALICE);
    const waiting = [{ name: 'one.pdf', bytes: Buffer.from('first retryable attachment in chat A') },
      { name: 'two.pdf', bytes: Buffer.from('second retryable attachment in chat A') }];
    const later = { name: 'three.pdf', bytes: Buffer.from('the refused attachment for chat B') };
    const uploads = () => a.routeCalls.filter((x) => x.method === 'POST' && x.path === '/v1/attachments/upload-url');
    const puts = () => a.store.calls.filter((x) => x.method === 'PUT');
    await c.open(ALICE);
    a.store.faults.put.push('refuse', 'refuse');
    c.view.paste(waiting.map((f) => c.view.file(f.name, 'application/pdf', f.bytes)));
    await c.answered(2); await a.settled('two failed uploads waiting in Alice');
    assert.equal(c.node.dataset.attachState, 'failed');
    assert.deepEqual([uploads().length, puts().length], [2, 2], 'both failures reached the signed upload PUT');
    const original = c.used('attachments.send').map((x) => JSON.parse(x.payload));
    assert.equal(original.length, 2);
    assert.notEqual(original[0].ref, original[1].ref);
    assert.ok(original.every((x) => x.chatRef === chatA));

    await c.open(BOB);
    assert.equal(c.view.by('composer-send').disabled, true, 'Send in B cannot retry A');
    await addFile(a, c, input, later);
    await c.answered(3); await a.settled(`${input} refused in Bob`);
    assert.deepEqual([c.node.dataset.attachState, c.note.hidden], ['unavailable', false]);
    assert.match(c.note.textContent, /waiting in another chat/i, 'MSGR-14.21: unavailable note identifies another chat');
    assert.match(c.note.textContent, /Return to that chat to retry them, then add this file again\./);
    assert.doesNotMatch(c.note.textContent, /select Send/i, 'the open chat cannot perform that retry');
    assert.deepEqual([uploads().length, puts().length, c.view.reads.length], [2, 2, 2], 'the refused file was neither uploaded nor read by FileReader');
    assert.deepEqual([c.used('attachments.begin').length, c.used('attachments.append').length, c.used('attachments.send').length],
      [input === 'picker' ? 2 : 3, 2, 2], 'a refused begin never reaches append or send');
    assert.deepEqual(c.used('attachments.pick').map((x) => JSON.parse(x.payload)), input === 'picker' ? [{ chatRef: chatB, caption: '' }] : []);
    assert.equal(a.dialogs.picks, input === 'picker' ? 1 : 0, 'only the picker invokes the main-process dialog');
    assert.deepEqual([a.f.puts(alice).length, a.f.puts(bob).length, c.used('messages.send').length, c.t.children.length], [0, 0, 0, 0], 'no message for a failed or refused upload');

    await c.open(ALICE);
    assert.equal(c.view.by('composer-field').value, '');
    assert.equal(c.view.by('composer-send').disabled, false, 'both retry refs still enable Send in A');
    c.view.by('composer-send').click();
    await c.answered(5); await a.settled('both original uploads retried in Alice');
    assert.deepEqual(c.used('attachments.send').slice(2).map((x) => JSON.parse(x.payload)), original, 'Send retries the original refs for A, in order');
    assert.deepEqual([uploads().length, puts().length, c.node.dataset.attachState, c.note.hidden], [4, 4, 'queued', true], 'both upload-ticket and PUT sequences were reissued');
    assert.ok(puts()[0].body.equals(puts()[2].body) && puts()[1].body.equals(puts()[3].body), 'the retained ciphertext was retried');
    for (const n of [1, 2]) {
      const got = await a.peerReceives(a.f.device(alice, n));
      assert.deepEqual(got.map((g) => g.doc.attachments[0].fileName).sort(), waiting.map((f) => f.name), `Alice device ${n} opens exactly the two originals`);
      for (const file of waiting) assert.ok(got.find((g) => g.doc.attachments[0].fileName === file.name).plaintext.equals(file.bytes), `Alice device ${n}: ${file.name} bytes kept`);
    }
    assert.equal(a.f.puts(bob).length, 0, 'retrying A sends nothing to B');

    await c.open(BOB);
    await addFile(a, c, input, later);
    await c.answered(6); await a.settled(`${input} accepted in Bob after Alice retries`);
    assert.deepEqual([c.node.dataset.attachState, c.note.hidden, c.note.textContent, uploads().length, puts().length], ['queued', true, '', 5, 5]);
    assert.equal(c.view.reads.length, input === 'picker' ? 2 : 3, 'the picker never reads in the renderer');
    assert.equal(a.dialogs.picks, input === 'picker' ? 2 : 0);
    if (input === 'picker') {
      assert.deepEqual(c.used('attachments.pick').map((x) => JSON.parse(x.payload)),
        [{ chatRef: chatB, caption: '' }, { chatRef: chatB, caption: '' }], 'the same picker input retries the refused file in B');
      assert.deepEqual([c.used('attachments.begin').length, c.used('attachments.append').length, c.used('attachments.send').length],
        [2, 2, 4], 'both picker attempts stay on the main-process path');
    } else {
      assert.deepEqual([c.used('attachments.begin').length, c.used('attachments.append').length, c.used('attachments.send').length],
        [4, 3, 5], 'the previously refused file is read and relayed exactly once after recovery');
      const sent = JSON.parse(c.used('attachments.send').at(-1).payload);
      assert.deepEqual([sent.chatRef, sent.caption], [chatB, '']);
      assert.ok(original.every((x) => x.ref !== sent.ref), 'B gets a new staged ref after both A refs were retried');
    }
    const got = await a.peerReceives(a.f.device(bob, 1));
    assert.equal(got.length, 1, 'Bob receives exactly one attachment, after recovery');
    assert.equal(got[0].doc.attachments[0].fileName, later.name);
    assert.ok(got[0].plaintext.equals(later.bytes));
    await c.refreshed('Bob outgoing attachment shown');
    const shown = c.t.children.filter((n) => n.className === 'msg-own' && n.dataset.kind === 'attachment');
    assert.equal(shown.length, 1);
    assert.deepEqual([c.fileRow(shown[0]).name, c.fileRow(shown[0]).state], [later.name, 'Sent']);
  } finally { await a.cleanup(); }
});

test('Try again is usable again once a retry that failed straight back into the same state is answered', async () => {
  const a = await attachmentsFixture();
  try {
    const c = await ui(a), a1 = a.f.device(alice, 1);
    await a.f.pairWith(a1);
    await c.open(ALICE);
    a.store.faults.get.push('drop', 'drop');
    await a.f.deliver([await a.f.frame(a1, a.peerUpload(plaintextOf(5000), { fileName: 'scan.pdf', timestamp: a.h.clock.now - 500 }))]);
    await c.refreshed('received row');
    let row = c.fileRow(c.t.children.at(-1));
    row.retryButton.click();
    await c.view.until(() => c.t.dataset.retriesFiles === '1', 'retry answered');
    row = c.fileRow(c.t.children.at(-1));
    assert.deepEqual([row.state, row.retry, row.retryButton.disabled], ["Couldn't download", true, false], 'still failed, and Try again works again');
    row.retryButton.click();
    await c.view.until(() => c.t.dataset.retriesFiles === '2', 'second retry answered');
    await c.refreshed('ready row');
    assert.deepEqual([c.fileRow(c.t.children.at(-1)).state, c.used('attachments.retry').length], ['', 2]);
  } finally { await a.cleanup(); }
});

test('a received file: Try again after a failed download, then the explicit Save writes only the chosen file', async () => {
  const a = await attachmentsFixture();
  try {
    const c = await ui(a), a1 = a.f.device(alice, 1), plain = plaintextOf(5000);
    await a.f.pairWith(a1);
    await c.open(ALICE);
    a.store.faults.get.push('drop');
    await a.f.deliver([await a.f.frame(a1, a.peerUpload(plain, { fileName: 'scan.pdf', timestamp: a.h.clock.now - 500 }))]);
    await c.refreshed('received row');
    let row = c.fileRow(c.t.children.at(-1));
    assert.deepEqual([row.name, row.state, row.save, row.retry], ['scan.pdf', "Couldn't download", false, true]);
    row.retryButton.click();
    await c.view.until(() => c.used('attachments.retry').length === 1, 'retry asked');
    await a.settled('downloaded');
    await c.refreshed('ready row');
    row = c.fileRow(c.t.children.at(-1));
    assert.deepEqual([row.state, row.save, row.retry], ['', true, false]);
    a.dialogs.savePath = a.userFile('kept.pdf');
    row.saveButton.click();
    await c.view.until(() => c.t.dataset.savesFiles === '1', 'save answered');
    assert.deepEqual(await readdir(a.files), ['kept.pdf']);
    assert.ok((await readFile(a.dialogs.savePath)).equals(plain));
  } finally { await a.cleanup(); }
});

/** A received, downloaded file row ready to Save in the open chat. */
async function readyToSave(a, c) {
  const a1 = a.f.device(alice, 1);
  await a.f.pairWith(a1);
  await c.open(ALICE);
  await a.f.deliver([await a.f.frame(a1, a.peerUpload(plaintextOf(5000), { fileName: 'scan.pdf', timestamp: a.h.clock.now - 500 }))]);
  await a.settled('downloaded');
  await c.refreshed('ready row');
  return c.fileRow(c.t.children.at(-1));
}

test('a Save that fails in the main process (the chosen file could not be written or marked) is said in the composer note; Save works again', async () => {
  const a = await attachmentsFixture({ writeChosen: async () => { throw new Error('marking failed'); } });
  try {
    const c = await ui(a), row = await readyToSave(a, c);
    assert.equal(row.save, true);
    a.dialogs.savePath = a.userFile('kept.pdf');
    row.saveButton.click();
    await c.view.until(() => c.t.dataset.savesFiles === '1', 'failed save answered');
    assert.deepEqual([c.note.hidden, c.note.textContent], [false, "Couldn't save the file. Try again."]);
    assert.equal(c.fileRow(c.t.children.at(-1)).saveButton.disabled, false, 'Save is usable again');
  } finally { await a.cleanup(); }
});

test('a Save that worked or was cancelled says nothing in the composer note', async () => {
  const a = await attachmentsFixture();
  try {
    const c = await ui(a), row = await readyToSave(a, c);
    a.dialogs.savePath = null;
    row.saveButton.click();
    await c.view.until(() => c.t.dataset.savesFiles === '1', 'cancelled save answered');
    assert.deepEqual([c.note.hidden, c.note.textContent, (await readdir(a.files)).length], [true, '', 0]);
    a.dialogs.savePath = a.userFile('kept.pdf');
    c.fileRow(c.t.children.at(-1)).saveButton.click();
    await c.view.until(() => c.t.dataset.savesFiles === '2', 'save answered');
    assert.deepEqual([c.note.hidden, c.note.textContent, await readdir(a.files)], [true, '', ['kept.pdf']]);
  } finally { await a.cleanup(); }
});

test('Save / Try again keep a visible focus ring in an outgoing (accent) bubble: the ring is never accent on accent (WCAG 2.4.7)', async () => {
  const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  assert.match(css, /\.msg-own \{[^}]*background: var\(--color-accent-fade\);/, 'the outgoing bubble is the accent (fade) surface');
  // MSGR-11.101-DESKTOP: the rules are shared with the GIF Play / Pause button (one definition, same declarations).
  assert.match(css, /\.msg-file-action:focus-visible, \.msg-gif-play:focus-visible \{ outline: var\(--ws-focus-ring\) solid var\(--color-accent\); outline-offset: var\(--ws-focus-ring\); \}/);
  assert.match(css, /\.msg-own \.msg-file-action:focus-visible, \.msg-own \.msg-gif-play:focus-visible \{ outline-color: var\(--color-on-accent\); \}/, 'inside .msg-own the ring takes the bubble ink');
});
