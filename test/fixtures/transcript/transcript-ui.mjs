// TEST BUILD ONLY (MSGR-13.10-DESKTOP): the transcript-position suites' composition. State is the MSGR-13.3-DESKTOP search
// fixture (fixtures/search/state.mjs: a real linked encrypted store, the phone's snapshot applied over the production
// initial-sync path) with its seeded history, plus `long` more lines in Mara's chat, all written ONLY through the production
// writer search.ts recordMessageHistory(); a receive or a send is one more message through that same writer, which the
// renderer's own re-derive (search.js, over messages.open/messages.list through the production dispatcher) then surfaces.
// The UI is the verbatim ui.js + chats.js + search.js (+ multichat.js) + transcript.js in ONE vm context over the
// chat-list harness's scroll-modeled DOM (fixtures/chats/chats-ui.mjs). Signals, bounded and named: #transcript data-state
// per load, data-refreshed per applied re-derive, data-settled once transcript.js settled that state, data-position after
// every scroll. Time is controlled: the polls run only on tick().
import { messageRef } from '../../../dist/main/search.js';
import { loadMultichatUi, multichatFixture } from '../multichat/multichat-ui.mjs';
import { loadSearchUi } from '../search/search-ui.mjs';
import { searchFixture, T, day } from '../search/state.mjs';

const minute = 60_000;
export const ids = Object.freeze({ mara: 'conv-mara', priya: 'conv-priya' });

/** Adds the writer helpers to a search (or multichat) fixture and seeds the history plus `long` lines per chat in `chats`. */
async function seeded(f, { long, chats }) {
  await f.seed();
  let n = 0;
  // After the seeded history of each chat (Mara's newest is T - 2 days, Priya's T - 1 h) and before T.
  const base = { [ids.mara]: T - 2 * day, [ids.priya]: T - 50 * minute };
  /** One message through the production writer; resolves to its opaque message ref. */
  // MSGR-14.4-DESKTOP: `quote` (optional) is the quoted message id the writer stores with it (a reference only).
  f.write = async (conversationId, text, outgoing = false, quote = null) => {
    const id = `x${++n}`;
    await f.search.recordMessageHistory([{ conversationId, id, at: base[conversationId] + n * 1000, outgoing, text, expiresAt: null, quote }]);
    return messageRef(conversationId, id);
  };
  f.receive = (text, conversationId = ids.mara) => f.write(conversationId, text, false);
  f.send = (text, conversationId = ids.mara) => f.write(conversationId, text, true);
  for (const c of chats) for (let i = 0; i < long; i++) await f.write(c, `Earlier line ${i + 1}`, i % 3 === 0);
  return f;
}

export const transcriptFixture = async ({ long = 20, chats = [ids.mara] } = {}) => seeded(await searchFixture(), { long, chats });
export const multiTranscriptFixture = async ({ long = 20, chats = [ids.mara, ids.priya] } = {}) => seeded(await multichatFixture(), { long, chats });

/** The helpers over a loaded view (single-chat or multi-chat). */
function helpers(view) {
  const t = view.by('transcript'), jump = view.by('transcript-jump');
  const settledNow = () => t.dataset.settled === `${t.dataset.load ?? ''}:${t.dataset.refreshed ?? ''}`;
  /** Waits until transcript.js settled the transcript's current load/re-derive. */
  const settled = (name) => view.until(settledNow, `transcript position settled (${name})`);
  /** A message element's top relative to the transcript's top edge (what the reader sees move). */
  const offset = (ref, log = t) => { const n = log.children.find((m) => m.dataset.messageRef === ref); return n.getBoundingClientRect().top - log.getBoundingClientRect().top; };
  const max = (log = t) => log.scrollHeight - log.clientHeight;
  /** What the transcript SHOWS: its position, the bottom gap, the pill, the newest ref. */
  const geometry = (log = t) => ({ top: log.scrollTop, max: max(log), atNewest: max(log) - log.scrollTop === 0, pill: jump.hidden ? null : jump.textContent,
    // MSGR-34.3-DESKTOP: `count` is the message rows only (a time-gap separator is not a message; its height is in `max`).
    newest: log.children.at(-1)?.dataset.messageRef ?? null, count: log.children.filter((n) => n.className !== 'msg-separator').length });
  /** The first message whose bottom edge is below the top edge, and its offset. */
  /* MSGR-34.3-DESKTOP: a time-gap separator is never the anchor. */
  const anchorOf = (log = t) => { const n = log.children.find((m) => m.className !== 'msg-separator' && offset(m.dataset.messageRef, log) + m.height > 0); return { ref: n.dataset.messageRef, at: offset(n.dataset.messageRef, log) }; };
  /** A user scroll (wheel/drag) to `top`; resolves once transcript.js measured it (its scroll event ran). */
  const scrollTo = async (top, log = t) => {
    const writes = view.scrollWrites.length; log.scrollTop = top;
    if (log !== t) return;
    const want = max() - t.scrollTop <= 4 ? 'newest' : 'anchored';
    await view.until(() => view.scrollWrites.length > writes && t.dataset.position === want, `user scroll to ${top} measured`);
  };
  /** One poll turn: both polls armed, fired, the re-derive applied and its position settled. */
  const poll = async () => {
    const before = Number(t.dataset.refreshed ?? 0);
    await view.until(() => view.timers.length >= 2, 'chat list + transcript polls armed');
    view.tick();
    await view.until(() => Number(t.dataset.refreshed ?? 0) > before, `transcript re-derive ${before + 1}`);
    await settled(`re-derive ${before + 1}`);
  };
  /** One poll turn whose re-derive changes nothing: it ran (messages.open asked) and the poll re-armed after it. */
  const pollUnchanged = async () => {
    const opens = () => view.calls.filter((c) => c.channel === 'messages.open').length, before = opens();
    await view.until(() => view.timers.length >= 2, 'chat list + transcript polls armed');
    view.tick();
    await view.until(() => opens() > before && view.timers.length >= 2, 'the unchanged re-derive ran and the poll re-armed');
  };
  /** Opens a chat by its row and waits for its load to be settled. */
  const open = async (title) => {
    const n = view.signals.transcript.length;
    view.row(title).click();
    const shown = await view.until(() => view.signals.transcript.length > n, `transcript load ${n + 1}`).then(() => view.signals.transcript[n]);
    await settled(`load of ${title}`);
    return shown;
  };
  /** MSGR-14.26-DESKTOP: the platform's frame, for `log`'s scroll events. The harness delivers a scroll event in a microtask
   * after the write; the platform dispatches it at its NEXT FRAME, and layout can change in between (a re-wrap, a web font,
   * a card or thumbnail painted into a bubble after the write). From this call, `log`'s scroll events are held; held()
   * resolves once one is waiting; release() is that next frame: the listeners run ONCE (the platform coalesces a frame's
   * scroll events) with the geometry as it is then, and the hold ends. */
  const holdScrollEvents = (log = t) => {
    const listeners = log.listeners.scroll ?? [], waiting = [];
    log.listeners.scroll = [(event) => { waiting.push(event); }];
    return {
      held: () => view.until(() => waiting.length > 0, 'a scroll event is waiting for the next frame'),
      release: () => {
        log.listeners.scroll = listeners;
        if (waiting.length > 0) for (const fn of listeners) fn(waiting.at(-1));
        view.relayout();
      },
    };
  };
  /** Whether the message `ref` is fully inside `log`'s viewport (measured offset and height). */
  const visible = (ref, log = t) => {
    const n = log.children.find((m) => m.dataset.messageRef === ref);
    if (n === undefined) return false;
    const at = offset(ref, log);
    return at >= 0 && at + n.height <= log.clientHeight;
  };
  /** MSGR-21.3-DESKTOP: the refs of the rows search.js marked as arrivals (data-arrived), in `log` (the active one by default). */
  const arrived = (log = t) => log.children.filter((n) => n.dataset.arrived !== undefined).map((n) => n.dataset.messageRef);
  /** A row's animated bubble (an own row is its own bubble), and the row's animation delay (data-arrive-delay, which
   * workspace.css reads with attr() for the row and its bubble); null when unset. */
  const bubbleOf = (ref, log = t) => { const n = log.children.find((m) => m.dataset.messageRef === ref); return n === undefined ? null : n.className === 'msg' ? n.children[0] : n; };
  const delayOf = (ref, log = t) => log.children.find((m) => m.dataset.messageRef === ref)?.dataset.arriveDelay ?? null;
  /** The platform's animationend (it bubbles) for `name` on `node`, as a finished CSS animation dispatches it. */
  const endAnimation = (node, name) => node.dispatch('animationend', { animationName: name });
  return { t, jump, settled, offset, max, geometry, anchorOf, scrollTo, poll, pollUnchanged, open, holdScrollEvents, visible, arrived, bubbleOf, delayOf, endAnimation };
}

export async function loadTranscriptUi(f, options = {}) {
  const view = await loadSearchUi(f, options);
  await view.rendered(1);
  return Object.assign(view, helpers(view));
}

export async function loadMultiTranscriptUi(f, options = {}) {
  const view = await loadMultichatUi(f, options);
  await view.rendered(1); await view.restored();
  return Object.assign(view, helpers(view));
}
