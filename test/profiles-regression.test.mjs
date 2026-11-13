// Baseline-compatible behavioral regressions: no import of a module this ticket introduces.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createChats } from '../dist/main/chats.js';
import { decodePeerDocument } from '../dist/main/messages-codec.js';
import { pad } from '../dist/main/sync-codec.js';
import { linkedStateFormat, linkedStateRecordId } from '../dist/main/sync.js';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';

test('receive-retains-valid-key (semantic regression against the pre-profile decoder)', () => {
  const key = Buffer.alloc(32, 0x11).toString('base64');
  const result = decodePeerDocument(pad(Buffer.from(JSON.stringify({ v: 1, kind: 'text', timestamp: 1, body: 'kept', profileKey: key }))));
  assert.equal(result?.body, 'kept'); assert.equal(result?.profileKey, key);
});
test('fallback-profile-before-username-before-contact: username beats a stale synced title before a profile has resolved', () => {
  const aci = '11111111-1111-4111-8111-111111111111';
  const state = { format: linkedStateFormat, applied: { timestamp: 1, snapshotId: '55555555-5555-4555-8555-555555555555' },
    contacts: [{ aci, numberHashes: [], username: 'mara.42' }], groups: [],
    conversations: [{ id: 'conversation', kind: 'direct', recipientAci: aci, title: 'Stale contact title', timerSeconds: 0, pinned: false, blocked: false, requestState: 'accepted' }],
    settings: { readReceipts: false, typingIndicators: true, linkPreviews: false, defaultTimerSeconds: 0, numberVisibility: 'nobody', findByNumber: 'nobody' } };
  const store = { get: (namespace, id) => namespace === 'profile' && id === linkedStateRecordId ? state : undefined, put: async () => {} };
  const chats = createChats({ store: () => store, linked: () => true, drafts: () => [], now: () => 1 });
  assert.equal(chats.rows()[0].title, 'mara.42'); assert.equal(chats.contacts()[0].name, 'mara.42');
});
test('selected-header-refreshes-without-reselection when an existing row changes presentation', async () => {
  const ref = 'a'.repeat(32); let revision = 1, title = 'Before';
  const ui = await loadChatsUi(async (channel) => {
    if (channel === 'chats.status') return { schemaVersion: 1, linked: true, rows: 1, requests: 0, contacts: 0, revision };
    if (channel === 'chats.list') return { schemaVersion: 1, found: true, ref, title, kind: 'direct', onTop: false, timeLabel: '', unreadCount: 0, mentioned: false, draftPreview: '' };
    throw new Error('unused');
  });
  await ui.rendered(1); const selected = ui.row('Before'); selected.click();
  assert.equal(ui.by('conversation-name').textContent, 'Before');
  title = 'After'; revision++;
  await ui.armed(1); ui.tick(); await ui.rendered(2); await ui.idle();
  assert.equal(ui.row('After'), selected); assert.equal(selected.getAttribute('aria-selected'), 'true');
  assert.equal(ui.by('conversation-name').textContent, 'After');
});
