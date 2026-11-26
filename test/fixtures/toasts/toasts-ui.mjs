// TEST BUILD ONLY. Real encrypted store, phone snapshot, libsignal peers, receive/send services and production dispatcher.
// Fakes: relay edge, focus/visibility and deadlines. No renderer arrival is injected by acceptance tests.
import { createChatLayout } from '../../../dist/main/chat-layout.js';
import { chatLayoutBoundary } from '../../../dist/main/chat-layout-boundary.js';
import { chatsBoundary } from '../../../dist/main/chats-boundary.js';
import { createChats } from '../../../dist/main/chats.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { loadChatsUi } from '../chats/chats-ui.mjs';
import { alice, bob, cara, entrypoint, messagesFixture } from '../messages/harness.mjs';
import { peerDevice, textDoc } from '../messages/peers.mjs';
import { chunkSnapshot, vector } from '../sync/phone.mjs';

export const names = Object.freeze({ mara: 'Mara Okafor', union: 'Tenants Union', dad: 'Dad', jonas: 'Jonas Reyes', priya: 'Priya Lal' });
const peers = { mara: alice, dad: bob, jonas: cara, priya: '55555555-5555-4555-8555-555555555555' };
export async function toastFixture() {
  const f = await messagesFixture({ safety: true });
  try {
    const state = JSON.parse(vector.snapshot);
    for (const [who, aci] of Object.entries(peers)) {
      if (!f.accounts.has(aci)) f.accounts.set(aci, [peerDevice({ aci })]);
      if (!state.contacts.some((c) => c.aci === aci)) state.contacts.push({ aci, numberHashes: [] });
      // MSGR-15.18-DESKTOP: a synced username outranks the phone-synced label, so the vector's cara.07 is dropped for the
      // contact this fixture names by its conversation title.
      for (const contact of state.contacts) if (contact.aci === aci) delete contact.username;
      let c = state.conversations.find((r) => r.kind === 'direct' && r.recipientAci === aci);
      if (!c) { c = { id: `toast-${who}`, kind: 'direct', recipientAci: aci, pinned: false }; state.conversations.push(c); }
      Object.assign(c, { title: names[who], timerSeconds: 0, blocked: false, requestState: 'accepted' });
    }
    for (const g of state.groups) { g.name = names.union; for (const m of g.members) if (m.aci === vector.ownAci) m.aci = f.h.ctx.aci; }
    for (const c of state.conversations) if (c.kind === 'group') c.title = names.union;
    await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state)), { timestamp: vector.timestamp + 10 })));
    await f.settled('toast phone snapshot applied');
    const layout = createChatLayout({ store: () => f.h.store(), linked: () => f.h.context().state === 'ready-for-initial-sync', rows: () => f.h.chats.rows().map((r) => r.ref) });
    // The chat list as main.ts composes it: linked only while the encrypted linked context reads ready (the harness's own
    // chats instance is pinned linked). Row refs are the same content-derived chatRef either way.
    const chats = createChats({ store: () => f.h.store(), linked: () => f.h.context().state === 'ready-for-initial-sync',
      drafts: () => f.h.mailbox.drafts(), now: () => f.h.clock.now });
    const handlers = { ...f.handlers, ...chatsBoundary(() => chats, () => f.h.clock.now), ...chatLayoutBoundary(() => layout) }, views = [];
    f.snapshot = state;
    f.intercept = null;
    const call = (channel, payload = {}) => {
      const next = () => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
      return f.intercept ? f.intercept(channel, payload, next) : next();
    };
    const cleanup = f.cleanup;
    f.cleanup = async () => { for (const view of views) await view.idle(); await layout.settled(); await cleanup(); };
    f.peer = (who) => f.device(peers[who]);
    // Every peer pairs over its OWN one-time prekey (f.pairWith hands each peer the first key of one shared upload, which
    // only the first PreKeySignalMessage may consume: a second peer's first message would be refused as `decrypt`).
    let upload = null, nextPrekey = 0;
    const pair = async (device) => {
      upload ??= await f.h.publishPrekeys();
      const oneTimePreKeys = upload.oneTimePreKeys.slice(nextPrekey++);
      if (oneTimePreKeys.length === 0) throw new Error('toast fixture: one-time prekeys exhausted');
      await device.installFromUpload(f.me(), { ...upload, oneTimePreKeys }, f.h.ctx.registrationId);
    };
    f.receive = async (who, text, { duplicate = false, doc = null } = {}) => {
      const device = f.peer(who);
      if (!device.hasSession(f.me())) await pair(device);
      // A peer's message is sent a second after whatever happened before (a reply sent here included): a later timestamp
      // than this computer's own sends, as on a real clock, so it reads as unread activity after them.
      f.h.clock.now += 1000;
      const frame = await f.frame(device, doc ?? textDoc(f.h.clock.now, text));
      await f.deliver(duplicate ? [frame, frame] : [frame]); return frame;
    };
    f.load = async (options = {}) => {
      const view = await loadChatsUi(call, { search: true, multichat: true, toasts: true, ...options }); views.push(view);
      const region = view.by('toasts');
      await view.rendered(1); await view.idle();
      if (view.toastsLoaded) await view.until(() => Number(region.dataset.scans) > 0, 'initial arrival baseline consumed');
      await view.until(() => view.columns.dataset.state !== undefined, 'production layout restore answered');
      view.cards = () => Array.from(region.children);
      view.card = (who) => view.cards().find((c) => c.children[0].getAttribute('aria-label') === `Open ${names[who]}`) ?? null;
      view.poll = async () => {
        const before = Number(region.dataset.scans ?? 0);
        // One chat-list poll period: chats.js polls every second while visible, every five seconds while hidden (MSGR-11.71-DESKTOP).
        await view.advance(view.document.hidden ? 5000 : 1000); await view.idle();
        if (view.toastsLoaded) await view.until(() => Number(region.dataset.scans) > before, 'completed relevant arrival scan');
      };
      view.open = async (who) => { const before = view.signals.transcript.length; view.row(names[who]).click();
        await view.until(() => view.signals.transcript.length > before, `${names[who]} transcript loaded`); await view.idle(); };
      view.add = async (who) => {
        const row = view.row(names[who]), before = view.signals.transcript.length;
        const slot = view.by('chat-row-adds').children.find((s) => s.dataset.row === row.dataset.ref); slot.children[0].click();
        await view.until(() => view.signals.transcript.length > before, `${names[who]} column loaded`); await view.idle();
      };
      // multichat.js hands a preview's kept nodes back only when its COLUMN is activated (a row click reloads the chat).
      view.activate = async (who) => {
        const ref = view.row(names[who]).dataset.ref, column = view.columns.children.find((c) => c.dataset.ref === ref), before = view.signals.transcript.length;
        column.children[0].click();
        await view.until(() => view.signals.transcript.length > before, `${names[who]} column handed back`); await view.idle();
      };
      view.log = (who) => {
        const c = view.columns.children.find((c) => c.dataset.ref === view.row(names[who]).dataset.ref);
        return c === view.conversation ? view.by('transcript') : c?.children.find((n) => n.className === 'transcript');
      };
      view.reply = (who, text) => { const field = view.card(who).children[2].children[0]; field.value = text; field.dispatch('input'); return field; };
      return view;
    };
    return f;
  } catch (error) { await f.cleanup(); throw error; }
}

export const textOf = (node) => (node.className === 'msg-own' ? node : node.children[0]).children[0].textContent;
export const titles = (view) => view.cards().map((c) => c.children[0].children[1].children[0].children[0].textContent);
export const bodyOf = (card) => card.children[0].children[1].children[1].textContent;
