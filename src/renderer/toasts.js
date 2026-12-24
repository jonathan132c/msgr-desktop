'use strict';
// MSGR-19.3-DESKTOP. Renderer-local presentation only: the arrival scan below reads incoming refs over search.js's lane; the listed
// row supplies identity/colour and ui.js/multichat.js own Open. Quick reply uses the composer's existing validated send
// boundary, with no draft, quote or column side effect. No global, persistence, network, OS notification or diagnostics.
// MSGR-19.6-DESKTOP: reaction cards come only from the main process's notify.next feed (title / body text, an opaque row ref).
(() => {
  const region = document.getElementById('toasts'), rows = document.getElementById('chat-rows'), columns = document.getElementById('columns');
  const bridge = window.msgr;
  if (!region || !rows || !bridge) return;
  const cards = new Map(), lifetime = 6000, cap = 3;
  // compose.js's `held` copy (MSGR-15.2-DESKTOP), verbatim.
  const held = 'Not sent yet: the safety number with this contact changed. Review and accept it in Details to send.';
  const heldGroup = "Not sent yet: the safety number of someone in this group changed. Open your chat with them and accept it in that chat's Details to send.";
  let changes = 0, sends = 0;
  const signal = () => { region.dataset.changed = String(++changes); };
  const el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const rowFor = (ref) => Array.from(rows.children).find((r) => r.dataset.ref === ref) ?? null;
  const isOpen = (ref) => rowFor(ref)?.getAttribute('aria-selected') === 'true' || (columns && Array.from(columns.children).some((c) => c.dataset.ref === ref));
  const foreground = () => document.hasFocus() && !document.hidden;
  const cancel = (p) => { p.generation++; if (p.timer !== null) clearTimeout(p.timer); p.timer = null; };
  const drop = (p) => {
    if (cards.get(p.ref) !== p) return;
    cancel(p); cards.delete(p.ref); p.node.remove(); signal();
  };
  const arm = (p) => {
    cancel(p);
    if (p.pauses.size || cards.get(p.ref) !== p) return;
    p.deadline = performance.now() + p.remaining;
    const generation = p.generation;
    p.timer = setTimeout(() => { if (generation === p.generation && cards.get(p.ref) === p) drop(p); }, p.remaining);
  };
  const pause = (p, reason, on) => {
    if (on && !p.pauses.has(reason)) {
      if (!p.pauses.size) { p.remaining = Math.max(0, p.deadline - performance.now()); cancel(p); }
      p.pauses.add(reason);
    } else if (!on && p.pauses.delete(reason) && !p.pauses.size) arm(p);
  };
  const make = (ref, row) => {
    const name = row.dataset.title || 'Unknown', node = el('div', 'toast'), open = el('button', 'toast-open');
    node.dataset.toastChat = ref; node.setAttribute('role', 'status'); node.setAttribute('aria-live', 'polite');
    const avatar = el('span', 'toast-avatar', row.dataset.initials || ''); avatar.setAttribute('aria-hidden', 'true');
    if (['orange', 'green', 'blue', 'purple'].includes(row.dataset.tint)) avatar.className += ` tint-${row.dataset.tint}`;
    const copy = el('span', 'toast-copy'), heading = el('span', 'toast-heading'), title = el('span', 'toast-name', name);
    const now = el('span', 'toast-now', 'now'), body = el('span', 'toast-body'); heading.append(title, now); copy.append(heading, body);
    open.type = 'button'; open.setAttribute('aria-label', `Open ${name}`); open.append(avatar, copy);
    const dismiss = el('button', 'toast-dismiss', '×'); dismiss.type = 'button'; dismiss.setAttribute('aria-label', 'Dismiss');
    const reply = el('div', 'toast-reply'), field = el('input', 'toast-field'), send = el('button', 'toast-send', 'Send');
    field.type = 'text'; field.maxLength = 4096; field.autocomplete = 'off';
    field.setAttribute('aria-label', `Reply to ${name}`); field.setAttribute('placeholder', `Reply to ${row.dataset.kind === 'direct' ? name.split(/\s+/)[0] : name}`);
    send.type = 'button'; send.setAttribute('aria-label', 'Send'); send.disabled = true;
    const note = el('span', 'toast-note'); note.hidden = true;
    reply.append(field, send); node.append(open, dismiss, reply, note);
    const p = { ref, node, title, body, field, send, note, count: 0, remaining: lifetime, deadline: 0, timer: null, generation: 0, pauses: new Set(), sending: false, composing: false };
    const update = () => { send.disabled = p.sending || field.value.trim() === ''; pause(p, 'text', field.value !== ''); };
    const submit = async () => {
      const text = field.value;
      if (p.sending || text.trim() === '' || !rowFor(ref) || cards.get(ref) !== p) return;
      p.sending = true; pause(p, 'sending', true); update(); note.textContent = ''; note.hidden = true; node.dataset.state = 'sending';
      const answer = await bridge.invoke('messages.send', { ref, text, quoteRef: '' }).catch(() => null);
      p.sending = false;
      // As compose.js: sent=true is accepted (queued, waiting or held). A failure keeps the input to retry. A held send is
      // taken (the field clears) but said, with compose.js's copy, on a card that stays until its timer or a dismissal.
      if (cards.get(ref) === p) {
        if (answer?.sent === true && answer.state !== 'held') drop(p);
        else if (answer?.sent === true) {
          field.value = ''; node.dataset.state = 'held'; note.hidden = false;
          note.textContent = row.dataset.kind === 'group' ? heldGroup : held;
          update(); pause(p, 'sending', false);
        } else {
          node.dataset.state = answer?.state === 'unsupported' ? 'unsupported' : 'failed';
          note.hidden = false; note.textContent = answer?.state === 'unsupported' ? "Can't send to this chat." : "Couldn't send. Your message is still here. Try again.";
          update(); pause(p, 'sending', false);
        }
      }
      region.dataset.sends = String(++sends);
    };
    open.addEventListener('click', () => { const row = rowFor(ref); drop(p); if (row) row.click(); });
    dismiss.addEventListener('click', () => drop(p));
    node.addEventListener('pointerenter', () => pause(p, 'pointer', true));
    node.addEventListener('pointerleave', () => pause(p, 'pointer', false));
    field.addEventListener('focus', () => pause(p, 'focus', true)); field.addEventListener('blur', () => pause(p, 'focus', false));
    field.addEventListener('input', update);
    field.addEventListener('compositionstart', () => { p.composing = true; }); field.addEventListener('compositionend', () => { p.composing = false; });
    field.addEventListener('keydown', (event) => {
      if (p.composing || event.isComposing === true || event.keyCode === 229 || event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault(); void submit();
    });
    send.addEventListener('click', () => { void submit(); });
    return p;
  };
  /** The chat's card (made or moved to the newest end of `cards`), its name line and message line set, then shown on top. */
  const raise = (ref, row, name, text, kind) => {
    const p = cards.get(ref) ?? make(ref, row);
    cards.delete(ref); cards.set(ref, p);
    p.title.textContent = name; p.body.textContent = text(p);
    if (kind) p.node.dataset.toastKind = kind; else delete p.node.dataset.toastKind;
    if (region.children[0] !== p.node) {
      // A state-preserving move keeps a focused reply's caret/composition. The fallback restores focus on older engines.
      const focused = document.activeElement === p.field;
      if (p.node.parentNode === region && typeof region.moveBefore === 'function') region.moveBefore(p.node, region.children[0] ?? null);
      else { region.insertBefore(p.node, region.children[0] ?? null); if (focused) p.field.focus({ preventScroll: true }); }
    }
    while (cards.size > cap) drop(cards.values().next().value);
    p.remaining = lifetime; arm(p); signal();
  };
  // MSGR-16.7-DESKTOP: a chat the main process says does not alert (chats.list `notify`, chats.js data-notify) raises no toast: `muted` never, `mentions`
  // only for an arrival that carried a MENTION EDGE (the row's mention part of data-activity going false -> true), a word outside the closed three never.
  const quietNotify = (row, mention) => { const n = row.dataset.notify ?? 'all'; return n === 'all' ? false : n === 'mentions' ? mention !== true : true; };
  region.addEventListener('msgr:incoming', (event) => {
    const { ref, messages } = event.detail, row = rowFor(ref);
    if (!row || !foreground() || isOpen(ref) || !messages.length || quietNotify(row, event.detail.mention)) return;
    const latest = messages[messages.length - 1], text = latest.text || latest.fileLabel || '';
    raise(ref, row, row.dataset.title || 'Unknown', (p) => { p.count += messages.length; return p.count > 1 ? `${p.count} new messages · ${text}` : text; }, '');
  });
  // MSGR-19.6-DESKTOP: a reaction to this account's message, composed by the main process while the window was focused
  // (reaction-notify.ts; unfocused it went to the OS instead), is TAKEN over notify.next once a second while the window is in
  // front, so each is shown at most once. Its chat on screen (selected or in a column) drops it: the reaction chip is there.
  // The card is the same chat's card (name line = the reactor, message line = "<name> liked your …"); data-toast-kind reaction.
  let taking = false, takes = 0;
  const takeReactions = async () => {
    if (taking || !foreground() || rows.dataset.state === 'unlinked') return;
    taking = true;
    try {
      for (let n = 0; n < cap * 3; n++) {
        const a = await bridge.invoke('notify.next', {}).catch(() => null);
        if (!a || a.found !== true || typeof a.ref !== 'string' || typeof a.title !== 'string' || typeof a.body !== 'string') break;
        const row = rowFor(a.ref);
        if (row && foreground() && !isOpen(a.ref) && !quietNotify(row, false)) raise(a.ref, row, a.title, () => a.body, 'reaction');
      }
    } finally { taking = false; region.dataset.reactionTakes = String(++takes); }
  };
  const tick = () => { setTimeout(tick, 1000); void takeReactions(); };
  setTimeout(tick, 1000);
  // Receive presentation over the SAME validated reads as the transcript: search.js (loaded earlier) hands over its window
  // reader (one lane shared with navigation and refresh) and its in-place reconciler once, on a synchronous
  // `msgr:arrivals-lane` from #transcript. A row is read only when its
  // activity (chats.list's opaque activity token, unread count, mention: chats.js data-activity; never the day-relative time
  // label, so a new day reads nothing) moved since it was last read, or it failed to read; the row list itself is never
  // rewritten from a read (its preview stays the draft only, so an expired or deleted message never lingers there);
  // the active transcript has its own refresh cadence. Idle preview columns must not alternate reads through the main
  // process's single-chat cache. A first read announces at most its unread increase. Later reads keep an append-sequence
  // frontier even when the 200-row window shrinks or empties: older history backfill never becomes an arrival.
  // Edits/receipts/reactions/file states never do. Batched chats publish oldest first, so prepending keeps the newest on top.
  // Catch-up after blur/hidden: a focus change asks chats.js for a snapshot at once, and every snapshot asked up to then
  // is consumed without announcing. A focus change also invalidates outstanding reads.
  const lane = {}, transcript = document.getElementById('transcript');
  if (transcript) transcript.dispatchEvent(new CustomEvent('msgr:arrivals-lane', { detail: lane }));
  const { readWindow, reconcile } = lane;
  if (typeof readWindow === 'function' && typeof reconcile === 'function') {
    const clamp = (n, max) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(max, Math.round(n))) : 0);
    const str = (v) => (typeof v === 'string' ? v : '');
    const selectedRef = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true')?.dataset.ref ?? '';
    const known = new Map();
    let epoch = 0, quiet = 0, catchingUp = false, initialized = false, scanning = false, pending = 0, pendingQuiet = false, scans = 0;
    const asked = () => Number(rows.dataset.asked) || 0;
    const openInColumn = (ref) => selectedRef() === ref || (columns && Array.from(columns.children).some((c) => c.dataset.ref === ref));
    const activityOf = (row) => str(row.dataset.activity);
    const scan = async (snapshot, silent = false) => {
      // Coalesced snapshots keep the OLDEST number: a catch-up snapshot among them still consumes rather than announces.
      if (scanning) { pending = pending === 0 ? Math.max(1, snapshot) : Math.min(pending, Math.max(1, snapshot)); pendingQuiet ||= silent; return; }
      scanning = true;
      const mine = epoch, suppress = silent || snapshot <= quiet || !foreground(), all = Array.from(rows.children), initial = !initialized;
      if (rows.dataset.state === 'linked') initialized = true;
      try {
        const arrivals = [];
        const listed = new Set(all.map((r) => r.dataset.ref));
        for (const ref of known.keys()) if (!listed.has(ref)) known.delete(ref);
        for (const row of all) {
          const ref = str(row.dataset.ref), activity = activityOf(row), unread = clamp(Number(row.dataset.unread), Number.MAX_SAFE_INTEGER);
          if (ref === '' || rows.dataset.state === 'unlinked') continue;
          let entry = known.get(ref);
          const first = entry === undefined;
          // The launch snapshot establishes history without opening every chat. A later new/relisted row starts at zero
          // unread instead: its first incoming message must not be mistaken for launch history.
          if (first) { entry = { activity, unread: initial ? unread : 0, sequence: null, revision: '', answers: [], retry: !initial && unread > 0, quiet: false }; known.set(ref, entry); }
          if (entry.activity === activity && !entry.retry) continue;
          const result = await readWindow(ref, '', entry.revision);
          if (known.get(ref) !== entry || rowFor(ref) !== row || rows.dataset.state === 'unlinked') continue;
          // Failed reads keep their message baseline, but also remember suppressed arrivals. Retrying after focus returns
          // must consume that background window rather than turn its messages into delayed foreground notifications.
          const consume = suppress || entry.quiet || mine !== epoch || !foreground();
          if (result.failed || result.o.found !== true) { entry.retry = true; entry.quiet ||= consume; continue; }
          const answers = result.same ? entry.answers : result.answers, added = unread - entry.unread;
          const mention = str(entry.activity).split(' ')[2] !== 'true' && activity.split(' ')[2] === 'true'; // MSGR-16.7: the mention edge of this move
          const incoming = answers.filter((m) => m.outgoing !== true && m.kind !== 'system' && m.sequence > (entry.sequence ?? 0))
            .sort((a, b) => a.sequence - b.sequence);
          const fresh = entry.sequence !== null ? incoming : added > 0 ? incoming.slice(-added) : [];
          // The whole-chat frontier includes older timestamps outside this window; they must also remain history if a
          // later expiry lets them backfill. Tombstones do not lower it, and failed reads never advance it.
          const sequence = Math.max(entry.sequence ?? 0, result.o.sequence);
          Object.assign(entry, { activity, unread, sequence, revision: result.seen, answers, retry: false, quiet: false });
          // multichat.js owns its preview refs/liveness and inert controls; transcript.js owns its scroll position.
          // MSGR-6.11-DESKTOP: `ref` names THIS chat, so a group's preview column re-derives its rows with the group's author lines.
          if (columns) columns.dispatchEvent(new CustomEvent('msgr:column-refresh', { detail: { ref, apply: (log) => reconcile(answers, log, ref) } }));
          if (fresh.length && !consume && !openInColumn(ref)) {
            arrivals.push({ ref, messages: fresh, row, mention, order: clamp(Number(row.dataset.order), Number.MAX_SAFE_INTEGER) });
          }
        }
        // Row order groups pinned chats ahead of unpinned ones. Use the rows' opaque activity tokens (chats.list numbers them
        // in the order their latest activity moved; no timestamp crosses IPC), not scan order or minute-resolution labels,
        // for aggregation, eviction and Escape. Recheck the focus epoch after the WHOLE batch.
        arrivals.sort((a, b) => a.order - b.order);
        if (mine === epoch && foreground()) for (const { ref, messages, row, mention } of arrivals) {
          if (rowFor(ref) === row && rows.dataset.state === 'linked' && !openInColumn(ref)) {
            region.dispatchEvent(new CustomEvent('msgr:incoming', { detail: { ref, messages, mention } }));
          }
        }
      } finally {
        scanning = false; region.dataset.scans = String(++scans);
        if (pending) { const next = pending, silent = pendingQuiet; pending = 0; pendingQuiet = false; void scan(next, silent); }
      }
    };
    // The catch-up snapshot is asked synchronously (chats.js numbers it in data-asked before this returns).
    const focusChanged = () => { epoch++; catchingUp = true; rows.dispatchEvent(new CustomEvent('msgr:chats-refresh')); quiet = asked(); };
    window.addEventListener('blur', focusChanged); window.addEventListener('focus', focusChanged);
    document.addEventListener('visibilitychange', focusChanged);
    rows.addEventListener('msgr:chats', (event) => {
      if (!event.detail.linked) { epoch++; known.clear(); initialized = false; }
      const snapshot = Number(event.detail.asked) || 0, silent = catchingUp;
      // A failed chats.status/list emits no snapshot. Keep catch-up armed until an applied snapshot requested at or after
      // the focus transition succeeds, even if that success needs a later poll.
      if (snapshot >= quiet) catchingUp = false;
      void scan(snapshot, silent);
    });
    // Deferred scripts may execute after the first IPC answer; consume an already-applied initial snapshot too.
    if (rows.dataset.snapshot !== undefined) void scan(asked());
  }
  const prune = () => { for (const p of cards.values()) if (!rowFor(p.ref) || isOpen(p.ref) || rows.dataset.state === 'unlinked') drop(p); };
  rows.addEventListener('msgr:chats', prune); rows.addEventListener('click', prune);
  if (columns) new MutationObserver(prune).observe(columns, { childList: true });
  // As the design export (`toasts: s.focused ? ... : []` over unchanged state): while the window is blurred or hidden the
  // region is hidden (toasts.css data-away) and every card paused, so a typed reply, a send in flight and the remaining
  // lifetime all survive until the window is back in front.
  const away = () => {
    const off = !foreground();
    for (const p of cards.values()) pause(p, 'away', off);
    if (region.dataset.away !== (off ? 'true' : '')) { region.dataset.away = off ? 'true' : ''; signal(); }
  };
  window.addEventListener('blur', away); window.addEventListener('focus', away); document.addEventListener('visibilitychange', away);
  // An Escape another surface already handled (a confirm, the viewer, a menu: defaultPrevented) is not the toasts' too.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 && cards.size) { event.preventDefault(); drop(Array.from(cards.values()).pop()); }
  });
})();
