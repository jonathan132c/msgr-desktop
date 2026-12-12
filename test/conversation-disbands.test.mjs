import test from 'node:test';
import assert from 'node:assert/strict';
import { createConversationDisbands } from '../dist/main/conversation-disbands.js';
import { directCutoff } from '../dist/main/conversation-cutoff.js';
import { actionsFixture, alice, refs } from './fixtures/chat-actions/state.mjs';

const eventId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const path = '/v1/conversation-disbands';
const reply = (status, value = {}) => ({ status, body: Buffer.from(JSON.stringify(value)) });

function service(f, send, ownAci = () => f.h.ctx.aci) {
  return createConversationDisbands({
    store: f.h.store, auth: () => f.h.ctx.deviceAuth(), ownAci, chats: f.h.chats, actions: f.actions,
    groups: { wipe: async () => 'wiped' }, mailbox: f.h.mailbox, exclusive: (work) => f.h.sync.exclusive(work), send,
  });
}

async function addMessage(f, text, at) {
  await f.h.search.recordMessageHistory([{
    conversationId: 'conv-alice', id: `${alice}:${at}`, at, text, outgoing: false, expiresAt: null,
  }]);
  await f.h.chats.recordConversationActivity('conv-alice', { at, unreadCount: 1, mentioned: false });
}

test('the direct disband action purges history immediately and acknowledges only after that purge', async () => {
  const f = await actionsFixture();
  try {
    const cutoff = f.h.clock.now, calls = [];
    await addMessage(f, 'erase', cutoff - 1);
    const deletion = service(f, async (method, url, _auth, body) => {
      calls.push([method, url]);
      if (method === 'POST') {
        assert.deepEqual(JSON.parse(body), { peer: alice });
        return reply(200, { id: eventId, target: alice, cutoff, kind: 'direct' });
      }
      assert.equal(f.h.search.query('erase').length, 0, 'old history is already gone when the device acknowledges');
      return reply(204);
    });
    assert.equal(deletion.allowed(refs.alice), true);
    assert.equal(deletion.allowed(refs.note), false);
    assert.equal(await deletion.disband(refs.alice), true);
    assert.deepEqual(calls, [['POST', `${path}/direct`], ['DELETE', `${path}/${eventId}`]]);
    assert.equal(directCutoff(f.h.store(), alice), cutoff);
    assert.equal((await f.order()).includes(refs.alice), false);
  } finally { await f.cleanup(); }
});

test('a delayed disband removes old history, preserves newer activity and safely retries a lost acknowledgement', async () => {
  const f = await actionsFixture();
  try {
    const cutoff = f.h.clock.now;
    await addMessage(f, 'erase', cutoff - 1);
    await addMessage(f, 'survives', cutoff + 1);
    let acks = 0;
    const deletion = service(f, async (method) => method === 'GET'
      ? reply(200, { events: [{ id: eventId, target: alice, cutoff, kind: 'direct' }] })
      : reply(++acks === 1 ? 503 : 204));
    await deletion.sync();
    await deletion.sync();
    assert.equal(acks, 2);
    assert.equal(f.h.search.query('erase').length, 0);
    assert.equal(f.h.search.query('survives').length, 1);
    assert.equal((await f.order()).includes(refs.alice), true);
  } finally { await f.cleanup(); }
});

test('a non-admin cannot send a group disband request through the service', async () => {
  const f = await actionsFixture();
  try {
    const deletion = service(f, () => assert.fail('a rejected action made a request'), () => 'ffffffff-ffff-4fff-8fff-ffffffffffff');
    assert.equal(deletion.allowed(refs.group), false);
    assert.equal(await deletion.disband(refs.group), false);
  } finally { await f.cleanup(); }
});

test('an older relay cannot disband a group without queuing events for recipients', async () => {
  const f = await actionsFixture();
  try {
    const calls = [];
    const admin = f.h.chats.listedChat(refs.group).group.members.find((member) => member.role === 'admin').aci;
    const deletion = service(f, async (method, url) => {
      calls.push([method, url]);
      return reply(method === 'GET' ? 404 : 204);
    }, () => admin);
    assert.equal(deletion.allowed(refs.group), true);
    assert.equal(await deletion.disband(refs.group), false);
    assert.deepEqual(calls, [['GET', path]]);
  } finally { await f.cleanup(); }
});
