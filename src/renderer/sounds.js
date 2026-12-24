'use strict';
// Message sounds (MSGR-20.3-DESKTOP). A classic deferred script wrapped so it adds no global, like multichat.js. It has no
// bridge call, network, storage write or logging. Its one authority (MSGR-20.6-DESKTOP) is a guarded READ of this window's
// 'msgr-sounds' storage key before every play: 'off' (written only by sounds-settings.js, Settings > Sounds) silences all
// three sounds; arrivals are still counted while off, so turning sounds on never replays them. It reveals the existing
// menu's sound-mute action, observes signals the other renderer scripts already write
// and plays the three bundled files (src/renderer/sounds/, copied verbatim; origin in docs/third-party.md), each preloaded
// once as an Audio element from a relative URL (CSP media-src 'self'):
//   - notification.wav when a received text arrives while the window does not have focus (the desktop posts no OS
//     notification, so this sound is its notification); message_incoming.mp3 when one arrives while it has focus, whether
//     or not that chat is open. Focus is document.hasFocus() at load, then the window's focus and blur events.
//   - message_outgoing.wav once when compose.js's messages.send answered that the text was taken (#composer data-sends moved
//     with data-state sent or held: compose.js's own `taken`); a refused send (failed, unsupported) and a later receipt
//     (which repaints only the own bubble's meta) play nothing.
// Received texts are read from the renderer's existing received-message path (ui.js itself appends nothing): messages.ts
// records each received text into the history AND adds one to its chat's unread count, so
//   (a) every listed chat: chats.js's poll answer (#chat-rows data-state, written once per answer) repaints a row's exact unread
//       badge; an INCREASE of a row's count is that many arrivals (a decrease, Mark as read, is none). The first answer only
//       records the counts, so launch plays nothing;
//       a successful menu Mark as read resets that chat's baseline to zero immediately, before the next list answer can
//       hide the reset behind a new arrival with the same unread total. A refused read never resets the baseline;
//   (b) the chat open in the active transcript: search.js's re-derive (#transcript data-refreshed) adds the new incoming
//       bubbles (div.msg, by message ref), even when the chat is marked read before its badge ever moves. A load
//       (data-load moved: a chat switch, a search result, a multi-chat hand-back) only records what shows.
//   The visible live transcript owns its arrivals; its badge is ignored. Other chats and hidden pages use the badge, and
//   their announcements are consumed when the transcript catches up. No transcript arrival leaves a debt to a badge:
//   Mark as read may clear that badge before it is ever polled, so such a debt could silence a later, distinct arrival.
// A chat whose row carries data-muted="true" plays nothing. folders.js owns this window's per-chat sound mutes, set by a
// trusted Mute sounds until window closes / Unmute sounds action in the existing row menu; no preference is stored or synced.
// A drain of several messages inside one second plays ONE sound: every incoming sound opens a quietMs window (a timer, not
// a clock read) in which further arrivals are silent. A rejected play() (an autoplay policy) is dropped quietly.
// Signals: #chat-rows data-state, #row-menu data-acted (data-action-ref / data-action), #transcript data-load / data-refreshed,
// #composer data-sends. Observe completed poll
// answers, not badge text mutations: chats.js writes data-state last, after every row is painted, including unchanged polls.
// Nothing here logs, and no message text or chat identity is kept beyond the opaque row and message refs it compares.
(() => {
  const by = (id) => document.getElementById(id);
  const rows = by('chat-rows'), transcript = by('transcript'), composer = by('composer');
  // Without the markup or the platform's Audio / focus surface there is nothing to play: the page is left exactly as it is.
  if (!rows || !transcript || !composer || typeof Audio !== 'function' || typeof MutationObserver !== 'function'
    || typeof document.hasFocus !== 'function' || typeof window.addEventListener !== 'function') return;
  const quietMs = 1000, graceRounds = 3;
  const load = (file) => { const a = new Audio(`./sounds/${file}`); a.preload = 'auto'; return a; };
  const sounds = { notification: load('notification.wav'), incoming: load('message_incoming.mp3'), outgoing: load('message_outgoing.wav') };
  // The existing row menu owns the action and its keyboard/focus handling. Offer it only while this sound script is active.
  const muteItem = by('row-menu-mute');
  if (muteItem) muteItem.hidden = false;
  // MSGR-20.6-DESKTOP: Settings > Sounds. Read before EVERY play, never cached, so a change applies to the next sound without a
  // reload. Only 'off' silences; an absent key or a storage that throws plays (the default).
  const soundsOn = () => { try { return window.localStorage.getItem('msgr-sounds') !== 'off'; } catch { return true; } };
  const play = (audio) => {
    if (!soundsOn()) return;
    try {
      audio.currentTime = 0;
      const p = audio.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* a platform that cannot play leaves the page as it is */ }
  };

  let focused = document.hasFocus() === true;
  window.addEventListener('focus', () => { focused = true; });
  window.addEventListener('blur', () => { focused = false; });

  const rowFor = (ref) => Array.from(rows.children).find((r) => r.dataset.ref === ref) ?? null;
  const selectedRef = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true')?.dataset.ref ?? '';
  // MSGR-16.7-DESKTOP: a chat the main process says does not alert (chats.list `notify`, chats.js data-notify) plays no incoming sound either;
  // a `mentions` chat sounds only on a MENTION EDGE (the row's mention part of data-activity going false -> true in the poll just read), and
  // a word outside all / mentions / muted is silent. The window-local data-muted (MSGR-20.3) is independent and keeps its own meaning.
  const mentionOf = (row) => (row.dataset.activity ?? '').split(' ')[2] === 'true';
  let mentioned = new Map(), edge = new Set();
  const silent = (ref) => { const n = rowFor(ref)?.dataset.notify ?? 'all'; return n === 'all' ? false : n === 'mentions' ? !edge.has(ref) : true; };
  const muted = (ref) => rowFor(ref)?.dataset.muted === 'true' || silent(ref);
  let shownChat = selectedRef();
  // A selection can change before its asynchronous load lands: the previous chat's data-live is not the new chat's.
  const liveRef = () => !document.hidden && transcript.dataset.live === 'true' && shownChat === selectedRef() ? shownChat : '';

  let quiet = false;
  /** One arrival to announce: the focused / unfocused sound, unless a sound played less than quietMs ago. */
  const arrived = () => {
    if (quiet) return;
    quiet = true;
    setTimeout(() => { quiet = false; }, quietMs);
    play(focused ? sounds.incoming : sounds.notification);
  };
  // Per chat ref, badge announcements the transcript has not shown yet, each {n, age}. Ages move only while that chat is
  // the visible live active transcript (hidden pages and multi-chat previews do not re-derive). A fresh load settles it.
  const owed = new Map();
  const settle = (ref, keep) => { const left = (owed.get(ref) ?? []).filter(keep); if (left.length > 0) owed.set(ref, left); else owed.delete(ref); };
  const age = () => {
    const live = liveRef();
    if (live !== '') settle(live, (e) => ++e.age < graceRounds);
  };
  const seenBadge = (ref, n) => {
    const entries = owed.get(ref) ?? [], last = entries[entries.length - 1];
    // Paused transcripts can owe many arrivals, but never need an entry per arrival at the same age.
    if (last && last.age === 0) last.n += n;
    else entries.push({ n, age: 0 });
    owed.set(ref, entries);
    if (!muted(ref)) arrived();
  };
  /** Consume the badge announcements before announcing new incoming transcript refs. */
  const seenTranscript = (ref, n) => {
    let fresh = n;
    for (const e of owed.get(ref) ?? []) { const t = Math.min(e.n, fresh); e.n -= t; fresh -= t; }
    settle(ref, (e) => e.n > 0);
    if (fresh > 0 && !muted(ref)) arrived();
  };

  // (a) The chat list: each row's exact unread count, by its opaque ref.
  const badgeOf = (node) => {
    for (const c of Array.from(node.children)) { if (c.className === 'chat-row-badge') return c; const b = badgeOf(c); if (b) return b; }
    return null;
  };
  const unreadOf = (row) => {
    const badge = badgeOf(row);
    if (!badge || badge.hidden) return 0;
    const n = Number.parseInt(badge.textContent, 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const counts = new Map();
  const rowMenu = by('row-menu');
  let acted = rowMenu?.dataset.acted ?? '';
  const scanRead = () => {
    const now = rowMenu.dataset.acted ?? '';
    if (now === acted) return;
    acted = now;
    const ref = rowMenu.dataset.actionRef ?? '';
    // receipts.ts clears unread on a successful messages.read. The next list poll may see another message already, so
    // comparing only its net unread total with the last poll would lose that arrival. Use the completed action's ref,
    // which remains the target even if the menu has since reopened for another chat. This reset itself makes no sound.
    if (rowMenu.dataset.action === 'read-done' && counts.has(ref)) counts.set(ref, 0);
  };
  let counted = false;
  const scanRows = () => {
    const state = rows.dataset.state;
    // Unlinked: the rows are gone, and the next linked list is a fresh baseline. A failed poll changes nothing.
    if (state === 'unlinked') { counts.clear(); owed.clear(); counted = false; mentioned = new Map(); edge = new Set(); return; }
    if (state !== 'linked') return;
    age();
    const now = new Map(), mentionsNow = new Map();
    for (const row of Array.from(rows.children)) { const ref = row.dataset.ref; if (typeof ref === 'string' && ref !== '') { now.set(ref, unreadOf(row)); mentionsNow.set(ref, mentionOf(row)); } }
    edge = new Set(counted ? Array.from(mentionsNow).filter(([ref, on]) => on && mentioned.get(ref) !== true).map(([ref]) => ref) : []);
    mentioned = mentionsNow;
    // Deleted / no-longer-listed chats cannot settle a later arrival. Keep no history of their opaque refs.
    for (const ref of owed.keys()) if (!now.has(ref)) owed.delete(ref);
    const live = liveRef();
    if (counted) for (const [ref, n] of now) {
      const more = n - (counts.get(ref) ?? 0);
      if (more > 0 && ref !== live) seenBadge(ref, more);
    }
    counts.clear();
    for (const [ref, n] of now) counts.set(ref, n);
    counted = true;
  };

  // (b) The active transcript: its incoming bubbles by message ref.
  const incoming = () => new Set(Array.from(transcript.children)
    .filter((n) => n.className === 'msg' && typeof n.dataset.messageRef === 'string' && n.dataset.messageRef !== '').map((n) => n.dataset.messageRef));
  let shownLoad = transcript.dataset.load ?? '', shown = incoming();
  const scanTranscript = () => {
    const now = incoming(), loadNow = transcript.dataset.load ?? '';
    if (loadNow !== shownLoad) {
      // A fresh load shows the chat's newest messages: whatever the badge announced for it is on screen. A multi-chat hand-back
      // (data-state kept) shows the nodes the preview kept, so what arrived meanwhile is still owed to its next re-derive.
      shownLoad = loadNow; shown = now; shownChat = selectedRef();
      if (transcript.dataset.state !== 'kept') owed.delete(shownChat);
      return;
    }
    let fresh = 0;
    for (const ref of now) if (!shown.has(ref)) fresh++;
    shown = now;
    const chat = selectedRef();
    if (fresh > 0 && chat !== '') seenTranscript(chat, fresh);
  };

  // Outgoing: one sound per answered send that compose.js counted as taken.
  let sends = composer.dataset.sends ?? '';
  const scanSends = () => {
    const now = composer.dataset.sends ?? '';
    if (now === sends) return;
    sends = now;
    if (composer.dataset.state === 'sent' || composer.dataset.state === 'held') play(sounds.outgoing);
  };

  new MutationObserver(scanRows).observe(rows, { attributes: true, attributeFilter: ['data-state'] });
  if (rowMenu) new MutationObserver(scanRead).observe(rowMenu, { attributes: true, attributeFilter: ['data-acted'] });
  new MutationObserver(scanTranscript).observe(transcript, { attributes: true, attributeFilter: ['data-load', 'data-refreshed'] });
  new MutationObserver(scanSends).observe(composer, { attributes: true, attributeFilter: ['data-sends'] });
  // A list already answered before this script ran is the baseline.
  scanRows();
})();
