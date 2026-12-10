// MSGR-13.8-DESKTOP capabilities through the production dispatcher (security.ts dispatchCapability) over
// chat-layout-boundary.ts, chat-layout.ts and chats.ts on the chat-list state written only by production writers
// (fixtures/chats/state.mjs, composed with the layout service as main.ts does in fixtures/multichat/multichat-ui.mjs): the
// registry entries, the exact schemas, malformed / foreign-sender refusals, and the relay rule: every ref chats.setLayout
// carries is re-derived against the rows listed NOW, so an unknown, duplicate or malformed ref refuses the whole write.
process.env.TZ = 'UTC';
// MSGR-16.5-DESKTOP appended appearance.* last; the registry tail offsets below include both new channels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { layoutNamespace, layoutRecordId } from '../dist/main/chat-layout.js';
import { chatRef } from '../dist/main/chats.js';
import { capabilities } from '../dist/main/security.js';
import { snapshot } from './fixtures/chats/state.mjs';
import { multichatFixture } from './fixtures/multichat/multichat-ui.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const [mara, self, jonas, priya, quiet] = ['conv-mara', 'conv-self', 'conv-jonas', 'conv-priya', 'conv-quiet'].map(chatRef);

test('the registry gains exactly chats.layout and chats.setLayout: typed, flat, no id, aci, hash or key field', async () => {
  // MSGR-13.4-DESKTOP's seven chats.folder* channels (+ MSGR-13.5-DESKTOP's chats.folderUndo) and MSGR-13.6-DESKTOP's three
  // request channels follow them.
  // (Then the composer three, the six attachments, MSGR-14.20-DESKTOP's attachments.thumbnail, MSGR-14.11-DESKTOP's
  // attachments.image, MSGR-14.12-DESKTOP's attachments.animation, MSGR-15.2's three safety.* channels, messages.openUrl,
  // MSGR-14.2-DESKTOP's messages.read, the MSGR-14.3 typing pair and MSGR-14.6's messages.edit.)
  assert.deepEqual(Object.keys(capabilities).slice(-106, -104), ['chats.layout', 'chats.setLayout']); // MSGR-14.8-DESKTOP appended messages.pin / messages.pins, MSGR-14.9-DESKTOP the three timer channels, MSGR-15.8-DESKTOP chats.report and MSGR-14.7-DESKTOP messages.delete, then MSGR-16.4-DESKTOP username.*, then MSGR-16.12-DESKTOP about.* after them
  assert.deepEqual(capabilities['chats.layout'], { request: {}, response: { schemaVersion: 'number', multi: 'boolean', refs: 'string', activeIndex: 'number' } });
  assert.deepEqual(capabilities['chats.setLayout'], { request: { multi: 'boolean', activeIndex: 'number', refs: 'string' },
    response: { schemaVersion: 'number', saved: 'boolean' } });
  for (const channel of ['chats.layout', 'chats.setLayout']) {
    for (const field of [...Object.keys(capabilities[channel].request), ...Object.keys(capabilities[channel].response)]) {
      assert.doesNotMatch(field, /aci|hash|number|phone|uuid|guid|key|^id$|conversation/i, `${channel}.${field}`);
    }
  }
  assert.match(await read('src/preload/preload.cjs'), /'messages\.list',\n {2}'chats\.layout', 'chats\.setLayout',/);
  const main = await read('src/main/main.ts');
  assert.match(main, /\.\.\.chatLayoutBoundary\(\(\) => chatLayout\),/, 'main.ts serves the layout table');
});

test('AC3: chats.setLayout persists the open chats as row refs and chats.layout restores them (production dispatcher)', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    assert.deepEqual(await f.call('chats.layout', {}), { schemaVersion: 1, multi: false, refs: '', activeIndex: 0 });
    assert.deepEqual(await f.call('chats.setLayout', { multi: true, activeIndex: 2, refs: [jonas, mara, priya].join(' ') }), { schemaVersion: 1, saved: true });
    assert.deepEqual(await f.call('chats.layout', {}), { schemaVersion: 1, multi: true, refs: [jonas, mara, priya].join(' '), activeIndex: 2 });
    assert.deepEqual(f.h.store().get(layoutNamespace, layoutRecordId).refs, [jonas, mara, priya], 'refs only: no conversation id is stored or returned');
    // Priya's conversation leaves the list (the phone deleted it): the restore drops it and re-points the active column.
    await f.apply({ ...snapshot, conversations: snapshot.conversations.map((c) => (c.id === 'conv-priya' ? { ...c, requestState: 'pending' } : c)) });
    assert.deepEqual(await f.call('chats.layout', {}), { schemaVersion: 1, multi: true, refs: [jonas, mara].join(' '), activeIndex: 1 });
    // Unlinked: nothing restores, nothing is written.
    f.link.linked = false;
    assert.deepEqual(await f.call('chats.layout', {}), { schemaVersion: 1, multi: false, refs: '', activeIndex: 0 });
    assert.deepEqual(await f.call('chats.setLayout', { multi: false, activeIndex: 0, refs: '' }), { schemaVersion: 1, saved: false });
  } finally { await f.cleanup(); }
});

test('AC3: an unknown, duplicate or malformed ref (or a malformed payload / foreign sender) is refused before anything is written', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    await f.call('chats.setLayout', { multi: true, activeIndex: 0, refs: [mara, self].join(' ') });
    const kept = f.h.store().get(layoutNamespace, layoutRecordId), requests = f.h.requests.length;
    const refused = [
      ['chats.setLayout', { multi: true, activeIndex: 0, refs: [mara, chatRef('conv-request')].join(' ') }],
      ['chats.setLayout', { multi: true, activeIndex: 0, refs: [mara, chatRef('conv-unknown')].join(' ') }],
      ['chats.setLayout', { multi: true, activeIndex: 0, refs: [jonas, jonas].join(' ') }],
      ['chats.setLayout', { multi: true, activeIndex: 0, refs: 'conv-mara' }],
      ['chats.setLayout', { multi: true, activeIndex: 0, refs: `${mara} ` }],
      ['chats.setLayout', { multi: true, activeIndex: 0, refs: [mara, self, jonas, priya, quiet].join(' ') }],
      ['chats.setLayout', { multi: false, activeIndex: 0, refs: [mara, self].join(' ') }],
      ['chats.setLayout', { multi: true, activeIndex: 5, refs: mara }],
      ['chats.setLayout', { multi: true, activeIndex: 0 }],
      ['chats.setLayout', { multi: 'true', activeIndex: 0, refs: mara }],
      ['chats.setLayout', { multi: true, activeIndex: '0', refs: mara }],
      ['chats.setLayout', { multi: true, activeIndex: 0, refs: [mara] }],
      ['chats.setLayout', { multi: true, activeIndex: 0, refs: mara, conversationId: 'conv-mara' }],
      ['chats.layout', { index: 0 }], ['chats.layout', null]];
    for (const [channel, payload] of refused) await assert.rejects(f.call(channel, payload), /capability refused/, `${channel} ${JSON.stringify(payload)}`);
    await assert.rejects(f.call('chats.setLayout', { multi: true, activeIndex: 0, refs: mara }, 'https://example.com/'), /capability refused/);
    await assert.rejects(f.call('chats.layout', {}, 'file:///etc/passwd'), /capability refused/);
    assert.deepEqual(f.h.store().get(layoutNamespace, layoutRecordId), kept, 'no refused request wrote anything');
    assert.equal(f.h.requests.length, requests, 'nothing was sent anywhere');
  } finally { await f.cleanup(); }
});
