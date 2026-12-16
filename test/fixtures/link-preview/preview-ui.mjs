// MSGR-14.16-DESKTOP: the production-UI harness of test/link-preview-ui.test.mjs, split out unchanged for the size gate: the
// verbatim renderer scripts (fixtures/transcript/transcript-ui.mjs `composer: true, preview: true`) answered by the production
// dispatcher, link-preview-boundary.ts, link-preview.ts (createLinkPreviews over a controlled page seam: the fetch and parse
// are a promise the test settles), links-boundary.ts and search.ts.
import { createLinkPreviews } from '../../../dist/main/link-preview.js';
import { linkPreviewBoundary } from '../../../dist/main/link-preview-boundary.js';
import { linksBoundary } from '../../../dist/main/links-boundary.js';
import { createMessages } from '../../../dist/main/messages.js';
import { messagesBoundary } from '../../../dist/main/messages-boundary.js';
import { createMailbox } from '../../../dist/main/outbox.js';
import { within } from '../unlink/harness.mjs';
import { T } from '../search/state.mjs';
import { loadTranscriptUi, transcriptFixture } from '../transcript/transcript-ui.mjs';

export const MARA = 'Mara Okafor', PRIYA = 'Priya Lal', URL1 = 'https://news.example/a';
export const CARD = { url: URL1, title: 'Shown title', description: 'Shown description' };

export async function previewUi({ empty = false, enabled = true, quotes = false, draftPut = null, more = [] } = {}) {
  const f = await transcriptFixture({ long: 0 });
  const setting = { enabled }, clock = { now: 0 };
  const pages = [], pageWaiters = new Map();
  const page = (index, name = `page fetch ${index + 1} entered`) => within(new Promise((resolve) => {
    if (pages[index]) resolve(pages[index]); else pageWaiters.set(index, resolve);
  }), name, 20000);
  const previews = createLinkPreviews({ enabled: () => setting.enabled,
    direct: (ref) => { const m = f.chats.members().find((x) => x.row.ref === ref); return m ? m.row.kind === 'direct' : null; },
    fetchPage: (url, signal) => new Promise((resolve, reject) => {
      const p = { url, resolve, reject, signal }, index = pages.length; pages.push(p);
      pageWaiters.get(index)?.(p); pageWaiters.delete(index);
      signal.addEventListener('abort', () => reject(new Error('preview cancelled')));
    }),
    parse: async () => ({ title: 'Made title', description: 'Made description' }) });
  // Real draft saving and reading through messages.ts / messages-boundary.ts over the encrypted mailbox. The message's
  // peers are unavailable in this composer harness: sends are retained, never networked, and still consume staged cards.
  // A draft-write seam holds or rejects the actual store put, after Messages.saveDraft's unchanged check.
  const store = f.h.store(), draftStore = { ids: (ns) => store.ids(ns), get: (ns, id) => store.get(ns, id), put: (ns, id, value) => draftPut(store, ns, id, value) };
  const mailbox = draftPut ? createMailbox(() => draftStore) : f.h.mailbox;
  const messages = createMessages({ context: () => f.h.context(), store: () => f.h.store(), peers: () => null,
    fetchBundle: async () => null, enqueue: async () => {}, sendNow: async () => null, received: () => [], now: () => f.clock.now,
    history: () => f.search, chats: () => f.chats, mailbox: () => mailbox, emit: async () => 'refused', exclusive: (work) => work(),
    previews: () => previews, typing: () => {}, timer: () => () => {}, screenshots: () => null });
  const opened = [];
  f.handlers = { ...f.handlers, ...messagesBoundary(() => messages), ...linkPreviewBoundary(() => previews, () => f.search, () => f.chats, (ref) => messages.draft(ref), () => clock.now),
    ...linksBoundary(() => f.search, () => f.chats, async (url) => { opened.push(url); }, () => 10_000 + opened.length * 2000) };
  // Stored before the view loads: one message with a card (as messages.ts records a sent or received one), one without.
  const at = T - 1000;
  await f.search.recordMessageHistory([{ conversationId: 'conv-mara', id: 'card-1', at, outgoing: false, text: `look ${URL1} here`, expiresAt: null, preview: { url: CARD.url, title: CARD.title, description: CARD.description } },
    { conversationId: 'conv-mara', id: 'plain-1', at: at + 1, outgoing: true, text: 'https://no-card.example/ and nothing stored', expiresAt: null },
    { conversationId: 'conv-mara', id: 'text-1', at: at + 2, outgoing: false, text: 'no link at all', expiresAt: null },
    // A peer card that names nothing (url only): kept by the codec, never shown.
    ...(empty ? [{ conversationId: 'conv-mara', id: 'empty-1', at: at + 3, outgoing: false, text: 'bare https://bare.example/x', expiresAt: null, preview: { url: 'https://bare.example/x', title: null, description: null } }] : []),
    // MSGR-11.103: extra stored rows a test names (e.g. more https rows, another chat's card), at + 10 onwards.
    ...more.map((m, i) => ({ conversationId: 'conv-mara', at: at + 10 + i, outgoing: false, expiresAt: null, ...m }))]);
  const view = await loadTranscriptUi(f, { composer: true, preview: true, quotes });
  const chip = view.by('composer-preview'), field = view.by('composer-field');
  const type = (text) => { field.value = text; field.dispatch('input'); };
  const asks = (channel) => view.calls.filter((c) => c.channel === channel).map((c) => JSON.parse(c.payload));
  const refOf = (title) => view.rows.children.find((r) => r.dataset.title === title).dataset.ref;
  const shows = () => ({ state: chip.dataset.state, hidden: chip.hidden, title: view.by('composer-preview-title').textContent, text: view.by('composer-preview-text').textContent,
    generate: !view.by('composer-preview-generate').hidden, remove: !view.by('composer-preview-remove').hidden });
  return { f, view, chip, field, type, asks, refOf, shows, pages, page, opened, setting, clock, messages,
    cleanup: async () => { previews.stop(); messages.stop(); await view.idle(); await messages.settled(); await f.cleanup(); } };
}
