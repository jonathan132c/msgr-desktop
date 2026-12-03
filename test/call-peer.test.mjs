// MSGR-15.9-DESKTOP AC3: who the call is with, through the PRODUCTION path: call-peer.ts over a real encrypted store (the
// linked messages harness: the production link flow, initial sync and chat list), the production profile resolver
// (profile.ts: relay GET /v1/profile, profile-cipher-v1 decrypt, the isolated media worker's sanitized thumbnail;
// fixtures/profile/harness.mjs fakes only the network edge), the production media protection, call-boundary.ts and the
// dispatcher, and the production call.js painting the answer (fixtures/call/call-ui.mjs). The call SESSION is a stub that
// reports the row's peer as its call partner: placing/answering is test/call.test.mjs and test/call-capability.test.mjs.
// Table-driven: profile name, then username, then contact name, never `Unknown` when one exists; the decrypted profile
// picture shows exactly when one is shared, and the media protection withdraws it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { callBoundary } from '../dist/main/call-boundary.js';
import { createMediaBridge } from '../dist/main/call-media.js';
import { callPeers } from '../dist/main/call-peer.js';
import { chatRef } from '../dist/main/chats.js';
import { dispatchCapability } from '../dist/main/security.js';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';
import { controlledTimers } from './fixtures/call/harness.mjs';
import { directRow, loadCallUi } from './fixtures/call/call-ui.mjs';
import { messagesFixture } from './fixtures/messages/harness.mjs';
import { peerKey, profileFixture, profilePath, wire, within } from './fixtures/profile/harness.mjs';
import { entrypoint } from './fixtures/unlink/harness.mjs';

const aci = (n) => `c0ffee00-0000-4000-8000-${String(n).padStart(12, '0')}`;
// profile: the name the peer's encrypted profile carries (null = no profile shared); picture: whether it shares an avatar.
const rows = [
  { name: 'profile, username and contact name: the profile name and its picture', profile: 'Profile Ines', picture: true, username: 'ines.42', contact: 'Ines (phone)', expect: 'Profile Ines' },
  { name: 'profile without a picture: the profile name, initials', profile: 'Profile Jonas', picture: false, username: 'jonas.7', contact: 'Jonas (phone)', expect: 'Profile Jonas' },
  { name: 'profile only', profile: 'Profile Priya', picture: true, username: null, contact: null, expect: 'Profile Priya' },
  { name: 'no profile: the username before the contact name', profile: null, username: 'mara.01', contact: 'Mara (phone)', expect: 'mara.01' },
  { name: 'no profile, no username: the contact name', profile: null, username: null, contact: 'Ola (phone)', expect: 'Ola (phone)' },
  { name: 'nothing at all: Unknown', profile: null, username: null, contact: null, expect: 'Unknown' },
].map((r, i) => ({ ...r, aci: aci(i + 1), id: `call-peer-${i + 1}` }));
const initials = (name) => name.trim().split(/\s+/u).slice(0, 2).map((w) => [...w][0] ?? '').join('').toUpperCase();

test('MSGR-15.9 AC3: table-driven profile / username / contact rows give the MSGR-15.18 fallback and the decrypted picture in the call UI', async () => {
  const m = await messagesFixture();
  const h = m.h, f = profileFixture(h);
  try {
    // The phone's synced state for the table's peers (contacts with or without a username; direct chats with or without a title),
    // plus a blocked direct chat and a group that call.place must refuse.
    const applied = readApplied(h.store());
    const contacts = [...applied.contacts, ...rows.map((r) => ({ aci: r.aci, numberHashes: [], ...(r.username ? { username: r.username } : {}) })),
      { aci: aci(90), numberHashes: [] }];
    const conversations = [...applied.conversations, ...rows.map((r) => ({ id: r.id, kind: 'direct', recipientAci: r.aci, ...(r.contact ? { title: r.contact } : {}),
      requestState: 'accepted', blocked: false, pinned: false, timerSeconds: 0 })),
    { id: 'call-peer-blocked', kind: 'direct', recipientAci: aci(90), title: 'Blocked', requestState: 'accepted', blocked: true, pinned: false, timerSeconds: 0 }];
    await h.store().put(syncNamespace, linkedStateRecordId, { ...applied, contacts, conversations });
    // Each shared profile resolves through the production path (learned key -> relay GET -> decrypt -> isolated thumbnail).
    for (const r of rows.filter((x) => x.profile)) {
      const commit = f.nextCommit();
      f.responses.set(profilePath(r.aci), wire(r.profile, { avatar: r.picture }));
      await f.profiles.learned(r.aci, peerKey.toString('base64'));
      await within(commit, `${r.profile} committed`);
    }
    const peers = callPeers({ store: () => h.store(), profiles: () => f.profiles, chats: () => f.chats, protection: f.protection });
    const bridge = createMediaBridge(controlledTimers().timer);
    let partner = '';
    const placed = [];
    const session = { status: () => ({ state: partner ? 'in-call' : 'idle', reason: '', peer: partner }),
      place: async (to) => { placed.push(to); return { state: 'idle', reason: '', peer: '' }; } };
    const handlers = callBoundary(() => session, () => bridge, () => peers);
    const ask = (channel, payload = {}) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });

    // call.place resolves only a listed, unblocked direct chat's opaque ref, in the main process.
    const groupRow = f.chats.members().find((c) => c.groupId);
    for (const ref of [chatRef('call-peer-blocked'), chatRef('no-such-chat'), groupRow?.row.ref ?? chatRef('none')]) await ask('call.place', { ref });
    assert.deepEqual(placed, [], 'a blocked, unknown or group ref places nothing');
    await ask('call.place', { ref: chatRef(rows[3].id) });
    assert.deepEqual(placed, [rows[3].aci]);

    for (const r of rows) {
      partner = r.aci;
      const answer = await ask('call.peer');
      assert.equal(answer.found, true, r.name);
      assert.equal(answer.name, r.expect, r.name);
      assert.equal(answer.state, r.profile && r.picture ? 'ready' : 'none', `${r.name}: picture`);
      if (answer.state === 'ready') assert.equal(Buffer.from(answer.rgba, 'base64').length, answer.width * answer.height * 4);
      assert.doesNotMatch(JSON.stringify(answer), new RegExp(`${r.aci}|https:|profileKey`), `${r.name}: no aci, URL or key`);
      // The production call.js shows exactly that answer: the name, and the picture's pixels or the initials.
      const ui = await loadCallUi(handlers, { rows: [directRow(chatRef(r.id))] });
      const shown = await ui.until((s) => s.state === 'in-call' && s.name !== '', `${r.name}: call UI`);
      assert.equal(shown.name, r.expect, `${r.name}: UI name`);
      assert.equal(shown.hidden, false);
      if (answer.state === 'ready') {
        assert.deepEqual(shown.picture, { width: answer.width, height: answer.height, rgba: answer.rgba }, `${r.name}: UI picture`);
        assert.equal(shown.initials, '');
      } else {
        assert.equal(shown.picture, null, `${r.name}: no picture`);
        assert.equal(shown.initials, initials(r.expect));
      }
    }

    // The media protection (screen locked) withdraws the pixels: call.peer answers `protected`, the page drops the picture
    // and keeps the name; unlocked, the picture comes back under a moved revision.
    partner = rows[0].aci;
    const ui = await loadCallUi(handlers, { rows: [directRow(chatRef(rows[0].id))] });
    const before = await ui.until((s) => s.state === 'in-call' && s.picture !== null, 'picture shown');
    f.protection.screenLocked(true);
    const locked = await ask('call.peer');
    assert.deepEqual({ found: locked.found, name: locked.name, state: locked.state, rgba: locked.rgba }, { found: false, name: '', state: 'protected', rgba: '' });
    const hiddenPicture = await ui.until((s) => s.state === 'in-call' && s.picture === null, 'picture withdrawn');
    assert.equal(hiddenPicture.name, rows[0].expect, 'the name stays');
    f.protection.screenLocked(false);
    const back = await ui.until((s) => s.state === 'in-call' && s.picture !== null, 'picture back');
    assert.deepEqual(back.picture, before.picture);
  } finally { await f.cleanup(); await m.cleanup(); }
});
