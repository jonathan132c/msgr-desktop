import test from 'node:test';
import assert from 'node:assert/strict';
import { loadChatsUi } from '../chats/chats-ui.mjs';
import { messagesFixture, alice } from '../messages/harness.mjs';

const name = 'Resolved fixture profile';
const body = 'Synthetic baseline text';
const key = Buffer.alloc(32, 0x11).toString('base64');

async function scenario(check) {
  const f = await messagesFixture();
  try {
    const ui = await loadChatsUi(f.call);
    ui.by('sync').hidden = false;
    await ui.rendered(1);
    const selected = ui.row('Alice Liddell');
    ui.activateButton(selected, 'Enter');
    await ui.idle();
    const sender = f.device(alice);
    await f.pairWith(sender);
    await f.deliver([await f.frame(sender, { v: 1, kind: 'text', timestamp: f.h.clock.now, body, profileKey: key })]);
    assert.ok((await f.transcript('Alice Liddell')).some((row) => row.text === body), 'baseline receive checkpoint');
    ui.tick(); await ui.rendered(2); await ui.idle();
    await check(f, ui, selected);
  } finally { await f.cleanup(); }
}

test('authorized keyed text requests the sender profile', () => scenario((f) => {
  assert.equal(f.h.requests.filter((call) => call.method === 'GET' && call.path === `/v1/profile/${alice}`).length,
    1, 'profile GET at completed receive checkpoint');
}));

test('received profile updates the same list and open header', () => scenario((_f, ui, selected) => {
  assert.deepEqual([selected.dataset.title, ui.by('conversation-name').textContent], [name, name],
    'resolved name at completed UI checkpoint');
}));
