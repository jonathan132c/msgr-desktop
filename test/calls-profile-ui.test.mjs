// MSGR-15.9-DESKTOP AC3: table-driven profile / username / contact fixtures produce the MSGR-15.18-DESKTOP fallback in the call UI
// (profile name, then username, then contact name, never Unknown when a value exists), and the decrypted profile picture shows
// there when one is shared. Driven end to end: the shipped call.js over the shipped markup (fixtures/calls/call-ui.mjs), its
// bridge the production dispatcher over call-boundary.ts, whose call.peer is profile-boundary.ts's own profiles.view of the
// call's row (index -1, as main.ts composes it), over the production chat list, profile resolver (the relay's sealed profile
// opened with the shared codec, the avatar decoded in the isolated media worker) and the linked store of the message path
// harness (fixtures/messages/harness.mjs, fixtures/profile/harness.mjs). The call itself is the production state machine over
// fixtures/calls/state.mjs's fake TURN / media host, its peer eligibility call-ports.ts callPeers over the same chat list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { callBoundary } from '../dist/main/call-boundary.js';
import { callPeers } from '../dist/main/call-ports.js';
import { dispatchCapability } from '../dist/main/security.js';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';
import { loadCallUi } from './fixtures/calls/call-ui.mjs';
import { callPorts, createCall } from './fixtures/calls/state.mjs';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { peerKey, profileFixture, profilePath, wire, within } from './fixtures/profile/harness.mjs';

const entry = 'file:///app/dist/renderer/index.html';

/** Alice's synced contact username and direct conversation title (null = absent), written as the phone's snapshot carries them. */
async function synced(m, { username, title }) {
  const state = readApplied(m.h.store());
  await m.h.store().put(syncNamespace, linkedStateRecordId, { ...state,
    contacts: state.contacts.map((c) => { if (c.aci !== alice) return c; const { username: _, ...rest } = c; return username ? { ...rest, username } : rest; }),
    conversations: state.conversations.map((c) => { if (c.recipientAci !== alice || c.kind !== 'direct') return c; const { title: _, ...rest } = c; return title ? { ...rest, title } : rest; }) });
}
/** The production pieces: the message path, the profile resolver + its view, the call service and the call UI over them. */
async function compose() {
  const m = await messagesFixture(), f = profileFixture(m.h);
  const p = callPorts();
  const call = createCall({ ...p.ports, ...callPeers(() => f.chats.members(), () => false) });
  const handlers = callBoundary(() => call, (ref) => f.handlers['profiles.view']({ ref, index: -1 }));
  const u = await loadCallUi({ invoke: (channel, payload, { trustedCall }) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload, trustedCall }) });
  const ref = f.chats.members().find((c) => c.aci === alice).row.ref;
  await u.select(u.row(ref, 'direct'));
  /** A fresh call to Alice from the header's Call control (ending any earlier one), then what the card shows. */
  const place = async () => { call.end(); call.end(); await u.tick('idle read'); await u.click(u.by('call-place')); await u.tick('peer read'); return u.shows(); };
  return { m, f, u, call, place, cleanup: async () => { await f.cleanup(); await m.cleanup(); } };
}
async function learn(f, name, avatar) {
  f.responses.set(profilePath(alice), wire(name, { avatar }));
  const commit = f.nextCommit();
  await f.profiles.learned(alice, peerKey.toString('base64'));
  await within(commit, `profile ${name} committed`);
}

test('MSGR-15.9 AC3 without a profile name: username, then contact name, never Unknown when a value exists (initials, no picture)', async () => {
  const c = await compose();
  try {
    const table = [
      { username: 'mara.07', title: 'Mara on the phone', name: 'mara.07', initials: 'M' },
      { username: null, title: 'Mara on the phone', name: 'Mara on the phone', initials: 'MO' },
      { username: 'jean-luc.42', title: null, name: 'jean-luc.42', initials: 'J' },
      { username: null, title: null, name: 'Unknown', initials: 'U' },
    ];
    for (const row of table) {
      await synced(c.m, row);
      const shown = await c.place();
      assert.deepEqual([shown.peer, shown.initials, shown.picture, shown.state], [row.name, row.initials, false, 'Calling…'], JSON.stringify(row));
    }
  } finally { await c.cleanup(); }
});

test('MSGR-15.9 AC3 a profile name wins over username and contact name, hyphenated exactly; without a shared picture the initials show', async () => {
  const c = await compose();
  try {
    await synced(c.m, { username: 'mara.07', title: 'Mara on the phone' });
    await learn(c.f, 'Anne-Marie Okafor-Lindqvist', false);
    const shown = await c.place();
    assert.deepEqual([shown.peer, shown.initials, shown.picture], ['Anne-Marie Okafor-Lindqvist', 'AO', false]);
  } finally { await c.cleanup(); }
});

test('MSGR-15.9 AC3 the decrypted profile picture shows in the call card when one is shared (painted pixels, no initials)', async () => {
  const c = await compose();
  try {
    await synced(c.m, { username: 'mara.07', title: 'Mara on the phone' });
    await learn(c.f, 'Mara Okafor', true);
    const shown = await c.place();
    assert.deepEqual([shown.peer, shown.picture, shown.initials], ['Mara Okafor', true, null]);
    assert.ok(c.u.canvas.paints >= 1 && c.u.canvas.width > 0 && c.u.canvas.height > 0);
    assert.ok(c.u.canvas.bitmap.some((v, i) => i % 4 !== 3 && v !== 0), 'decrypted, decoded pixels were painted');
  } finally { await c.cleanup(); }
});
