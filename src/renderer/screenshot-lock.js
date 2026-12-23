'use strict';
// Require screenshot blocking (MSGR-33.11-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global, loaded
// last. Its only authority is window.msgr.invoke over screenshots.status and screenshots.set, by the opaque row ref of the selected chat row
// (#chat-rows); the main process re-derives the ref, decides everything and owns EVERY word this script shows (textContent only).
//   - The selected chat is asked at once on a selection and every pollMs while the page is visible (paused while document.hidden, one ask on
//     becoming visible). A stale answer (another chat is selected now, or a newer ask started) paints nothing.
//   - LOCKED (the chat's requirement applies and this computer cannot block screenshots): the header stays, the transcript, the
//     "New messages" jump and the composer (with its note) are hidden and #screenshot-lock-card shows the title and the 1:1 or group body. The
//     main process sends no message content for such a chat at all, so hiding is the second line, never the only one. Unlocked: only what this
//     script hid is shown again.
//   - The peer's lock report: while the answer's `banner` is not '' #screenshot-banner shows it ABOVE the composer; it never hides the
//     composer (a banner alone leaves the transcript and composer exactly as they are), and '' removes it.
//   - The switches: #contact-profile-shots (a direct chat, in the contact details) and #group-shots-switch (a group, shown only when the
//     answer says this account may set it). Only a TRUSTED click sends ONE screenshots.set; the switch flips at once and a refused or
//     failed answer puts it back (a 403 also shows the main process's note, 'Only admins can change this', in #group-shots-note).
//   - SHIELDED (MSGR-33.12-DESKTOP; the requirement applies and this computer CAN block screenshots, macOS / Windows): the status call is also
//     the report of what is shown, {ref, open} = the selected chat plus the chats in the other columns (#columns' .column-preview data-ref,
//     at most three), and main sets the window's content protection from the stored rule. Its answer's `shielded` drives the white cover: while
//     shielded AND (the window is blurred OR a screenshot key is held) every open column gets one opaque white `.screenshot-whiteout` below its
//     header, over the transcript, banner and composer (the content is never hidden or moved, so the composer keeps focus and its draft). The
//     keys: PrintScreen, Meta+Shift+3 / 4 / 5 / S (event.code, since Shift changes event.key). The cover ends ONLY on an explicit event (window
//     focus, a keyup of the held key or a modifier) or an answer / selection saying the chat is not shielded, never on a timer. macOS system
//     shortcuts normally never reach the app and Windows often delivers only the PrintScreen keyup, so the window's content protection is the
//     real guard and the keys are best effort.
//   - MSGR-16.3-DESKTOP: LOCKED because protection is not VERIFIED (macOS / Windows with no observed, certified evidence) reads the same, with
//     main's title "This computer can't confirm screenshot blocking"; the answer's `lockedOpen` / `openNote` do the same per OTHER column
//     (the kept transcript nodes are removed, a `.screenshot-open-note` says why; data-locked on the column).
//   - MSGR-11.289-DESKTOP: when main's valid answer says such a column is no longer locked, the nodes this script removed are restored THROUGH
//     search.js's read lane (the `msgr:arrivals-lane` handshake toasts.js uses: one messages.open / messages.list read, no new channel) and ONE
//     `msgr:column-refresh` on #columns hands multichat.js the reconciler. This script never writes message nodes itself.
// Signals (attributes only): #conversation data-locked; each preview column data-locked; #screenshot-lock-card data-state locked | none; #screenshot-banner data-state
// shown | none; each switch data-state idle | saving | refused; #screenshot-lock-card data-polls (statuses answered); #columns data-whiteout
// on | off and each cover's data-state shown | none.
(() => {
  const by = (id) => document.getElementById(id);
  const rows = by('chat-rows'), conversation = by('conversation'), transcript = by('transcript'), composer = by('composer'), columns = by('columns');
  const card = by('screenshot-lock-card'), title = by('screenshot-lock-title'), body = by('screenshot-lock-body'), banner = by('screenshot-banner');
  const direct = by('contact-profile-shots'), group = by('group-shots-switch'), groupBox = by('group-shots'), groupNote = by('group-shots-note');
  const bridge = window.msgr;
  if (!bridge || !rows || !transcript || !composer || !card || !title || !body || !banner) return;
  const pollMs = 1000;
  // What a lock hides (and shows again): the transcript's pieces and the composer's own wrappers, each only if THIS script hid it.
  // MSGR-11.269 nit 4: #typing / #typing-live are deliberately NOT covered here. typing.js owns #typing.hidden and shows it again on a phrase
  // change, so a hide by this script would be undone on the next typing poll, and cover(false) would un-hide a row typing.js emptied
  // meanwhile; #typing-live must stay in the tree (MSGR-14.3). The main process answers a locked chat's typing.status inactive instead
  // (typing-boundary.ts), and typing.js then hides #typing and empties #typing-live itself.
  const covered = [transcript, by('transcript-jump'), by('composer-quote'), by('composer-preview'), by('composer-note'), composer].filter((n) => n);
  const hiddenByUs = new Set();
  const str = (v) => (typeof v === 'string' ? v : '');
  const selectedRef = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true')?.dataset.ref ?? '';
  const write = (node, text) => { if (node && node.textContent !== text) node.textContent = text; };
  let asks = 0, polls = 0, timer = null, shown = '', status = null;
  // The white cover (MSGR-33.12-DESKTOP): `shielded` is the last valid answer's, `blurred` the window's focus, `held` the screenshot key down.
  let shielded = false, blurred = typeof document.hasFocus === 'function' ? !document.hasFocus() : false, held = '';
  const covers = new WeakMap();
  const isRef = (v) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
  /** The open columns: the selected chat's section and every preview column that names its chat. */
  const sections = () => [conversation, ...(columns ? Array.from(columns.children).filter((c) => c !== conversation && isRef(c.dataset?.ref)) : [])].filter((n) => n);
  /** The refs of the OTHER columns' chats (at most three, distinct, never `ref`), space-joined. */
  const openRefs = (ref) => {
    const out = [];
    for (const c of sections()) { const r = c.dataset?.ref; if (c !== conversation && r !== ref && !out.includes(r) && out.length < 3) out.push(r); }
    return out.join(' ');
  };
  const headOf = (section) => Array.from(section.children).find((c) => String(c.className).split(' ').includes('conversation-head')) ?? null;
  const coverOf = (section) => {
    let node = covers.get(section);
    if (!node) {
      node = document.createElement('div'); node.className = 'screenshot-whiteout'; node.setAttribute('aria-hidden', 'true'); node.hidden = true; node.dataset.state = 'none';
      section.append(node); covers.set(section, node);
    }
    return node;
  };
  const paintCover = () => {
    const on = shielded && (blurred || held !== '');
    for (const section of sections()) {
      const node = coverOf(section), head = headOf(section);
      if (on && head) node.style.top = `${(Number(head.offsetTop) || 0) + (Number(head.offsetHeight) || 0)}px`;
      node.hidden = !on; node.dataset.state = on ? 'shown' : 'none';
    }
    if (columns) columns.dataset.whiteout = on ? 'on' : 'off';
  };
  // The keys a screenshot is taken with. Only a keydown / keyup of exactly these counts; any modifier release ends a held chord.
  const chord = (e) => e.code === 'PrintScreen' || e.key === 'PrintScreen'
    || (e.metaKey === true && e.shiftKey === true && (e.code === 'Digit3' || e.code === 'Digit4' || e.code === 'Digit5' || e.code === 'KeyS'));
  const modifier = (e) => e.key === 'Meta' || e.key === 'Shift' || e.code === 'MetaLeft' || e.code === 'MetaRight' || e.code === 'ShiftLeft' || e.code === 'ShiftRight';
  document.addEventListener('keydown', (e) => { if (chord(e)) { held = String(e.code || e.key); paintCover(); } });
  document.addEventListener('keyup', (e) => { if (held !== '' && (chord(e) || modifier(e) || e.code === held || e.key === held)) { held = ''; paintCover(); } });
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('blur', () => { blurred = true; paintCover(); });
    window.addEventListener('focus', () => { blurred = false; held = ''; paintCover(); });
  }

  // MSGR-16.3-DESKTOP: the OTHER columns' locked chats (the answer's `lockedOpen`, main-derived). A preview column keeps the transcript nodes it was
  // handed when it stopped being active, so a chat that becomes locked while kept would still hold its old content in the DOM: this REMOVES those nodes
  // (the log empties; a later activation refetches through search.js and main answers the locked, empty form) and says why in one per-column note
  // (role=group, aria-label = visible text = `openNote`, main's closed copy). The note is cleared when the chat leaves lockedOpen.
  const logOf = (section) => Array.from(section.children).find((c) => String(c.className).split(' ').includes('transcript')) ?? null;
  const openNotes = new WeakMap();
  // MSGR-11.289-DESKTOP nit 2: the way back. search.js (loaded earlier) hands over its window reader and reconciler on a synchronous event, as toasts.js
  // borrows them. `emptied` = the columns THIS script emptied; `gens` = a generation per column that every lock bumps, so a read in flight when the
  // column locks again is dropped; `reading` = at most one read in flight per column. Without the lane (search.js returned early) a restore is a
  // silent no-op, the earlier behavior, never a new failure.
  const lane = {};
  if (typeof CustomEvent === 'function' && transcript && typeof transcript.dispatchEvent === 'function') transcript.dispatchEvent(new CustomEvent('msgr:arrivals-lane', { detail: lane }));
  const canRestore = typeof lane.readWindow === 'function' && typeof lane.reconcile === 'function' && !!columns && typeof columns.dispatchEvent === 'function' && typeof CustomEvent === 'function';
  const emptied = new WeakSet(), gens = new WeakMap(), reading = new WeakSet();
  // A DECLINED partial case: multichat.js admits a column-refresh only for a LIVE (newest-window) preview. A column that showed an older, navigated
  // window (data-live 'false') is refused by that admission by design, so it stays blank after the unlock until it is activated, and activation re-fetches
  // because nothing was kept (the same as before this ticket). Opening that admission would digest-stale multichat.js's probe and transcript evidence.
  const restore = async (section, ref) => {
    const gen = gens.get(section) ?? 0;
    reading.add(section);
    let result = null;
    try { result = await lane.readWindow(ref, '', ''); } catch { result = null; } finally { reading.delete(section); }
    // Dropped, never applied: the column locked again meanwhile, was replaced or re-pointed, or is locked now.
    if (gens.get(section) !== gen || section.parentNode !== columns || section.dataset.ref !== ref || section.dataset.locked === 'true') return;
    // A failed or not-found read keeps the column in `emptied`, so the next unlocked poll retries (one read in flight at a time).
    if (!result || result.failed === true || !result.o || result.o.found !== true || !Array.isArray(result.answers)) return;
    emptied.delete(section);
    const answers = result.answers;
    columns.dispatchEvent(new CustomEvent('msgr:column-refresh', { detail: { ref, apply: (log) => lane.reconcile(answers, log, ref) } }));
  };
  const paintOpenLocked = (lockedOpen, text, answered) => {
    const locked = new Set(lockedOpen === '' || text === '' ? [] : lockedOpen.split(' ').filter(isRef));
    for (const section of sections()) {
      if (section === conversation) continue;
      const on = locked.has(section.dataset.ref);
      let note = openNotes.get(section);
      if (on) {
        const log = logOf(section);
        if (log && log.children.length > 0) log.replaceChildren();
        emptied.add(section); gens.set(section, (gens.get(section) ?? 0) + 1);
        if (!note) {
          note = document.createElement('p'); note.className = 'screenshot-open-note'; note.setAttribute('role', 'group');
          const head = headOf(section);
          if (head && head.nextSibling) section.insertBefore(note, head.nextSibling); else section.append(note);
          openNotes.set(section, note);
        }
        write(note, text); note.setAttribute('aria-label', text); note.hidden = false;
      } else if (note) { note.remove(); openNotes.delete(section); }
      section.dataset.locked = String(on);
      // Restore only on a VALID answer of main that says unlocked (a bridge failure paints null and never unlocks), for a column this script emptied.
      if (!on && answered && canRestore && emptied.has(section) && !reading.has(section)) void restore(section, section.dataset.ref);
    }
  };
  const cover = (on) => {
    if (on) { for (const node of covered) if (!node.hidden) { node.hidden = true; hiddenByUs.add(node); } return; }
    for (const node of hiddenByUs) node.hidden = false;
    hiddenByUs.clear();
  };
  const paintSwitch = (node, on, enabled) => {
    if (!node) return;
    node.setAttribute('aria-checked', String(on === true)); node.disabled = enabled !== true;
    if (node.dataset.state !== 'saving') node.dataset.state = 'idle';
  };
  /** Paints one answer for `ref` (the selected chat); nothing for a chat that is not the selected one any more. */
  const paint = (ref, a) => {
    status = a;
    const found = a && a.found === true && (a.kind === 'direct' || a.kind === 'group');
    const locked = found && a.locked === true, line = found ? str(a.banner) : '';
    cover(locked);
    card.hidden = !locked; card.dataset.state = locked ? 'locked' : 'none';
    write(title, locked ? str(a.lockTitle) : ''); write(body, locked ? str(a.lockBody) : '');
    if (conversation) conversation.dataset.locked = String(locked === true);
    banner.hidden = line === ''; banner.dataset.state = line === '' ? 'none' : 'shown'; write(banner, line);
    paintSwitch(direct, found && a.kind === 'direct' && a.required, found && a.kind === 'direct' && a.settable);
    const mayGroup = found && a.kind === 'group' && a.settable === true;
    if (groupBox) groupBox.hidden = !mayGroup;
    // MSGR-11.269 nit 5: read `refused` BEFORE paintSwitch resets data-state to idle (reading it after never saw 'refused'). The note then
    // survives the one paint that follows a 403 and is cleared whenever another chat is painted (`shown` is still the previous ref here).
    const refused = group?.dataset.state === 'refused';
    paintSwitch(group, found && a.kind === 'group' && a.required, mayGroup);
    if (groupNote && (ref !== shown || (!mayGroup && !refused))) { groupNote.hidden = true; write(groupNote, ''); }
    shown = ref;
    shielded = a !== null && a.shielded === true; paintCover();
    paintOpenLocked(a ? str(a.lockedOpen) : '', a ? str(a.openNote) : '', a !== null);
  };
  const clear = () => { cover(false); paint('', null); };
  const arm = () => { if (timer === null && !document.hidden) timer = setTimeout(() => { timer = null; void ask(); }, pollMs); };
  const valid = (a) => a && typeof a === 'object' && typeof a.found === 'boolean' && typeof a.shielded === 'boolean' && (a.found === false || a.kind === 'direct' || a.kind === 'group');
  const ask = async () => {
    const ref = selectedRef(), open = openRefs(ref), mine = ++asks;
    // Nothing shown and nothing protected: nothing to report. A previous shielded answer is still reported once, so main turns protection off.
    if (ref === '' && open === '' && !shielded) { if (shown !== '') clear(); arm(); return; }
    const a = await bridge.invoke('screenshots.status', { ref, open }).catch(() => null);
    if (mine !== asks || selectedRef() !== ref) return;
    // An answer this script cannot read keeps the chat as the main process last said it (never an invented unlock).
    if (valid(a)) { paint(ref, a); card.dataset.polls = String(++polls); }
    arm();
  };
  const restart = () => { if (timer !== null) { clearTimeout(timer); timer = null; } void ask(); };
  // A selection change removes the cover at once (the new chat is unknown until main answers); a protected one gets it back with its answer.
  rows.addEventListener('click', () => { if (selectedRef() !== shown) { status = null; shielded = false; paintCover(); } restart(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && timer === null) void ask(); });

  /** A trusted click on a switch: ONE screenshots.set for the selected chat; the switch flips now and goes back unless it was applied. */
  const wire = (node, kind) => {
    if (!node) return;
    node.addEventListener('click', async (event) => {
      if (event.isTrusted !== true || node.disabled || node.dataset.state === 'saving' || !status || status.kind !== kind) return;
      const ref = selectedRef(), was = node.getAttribute('aria-checked') === 'true', on = !was;
      if (ref === '') return;
      node.dataset.state = 'saving'; node.setAttribute('aria-checked', String(on));
      if (kind === 'group' && groupNote) { groupNote.hidden = true; write(groupNote, ''); }
      const answer = await bridge.invoke('screenshots.set', { ref, on }).catch(() => null);
      const done = answer && answer.done === true;
      node.dataset.state = done ? 'idle' : 'refused';
      if (!done) {
        node.setAttribute('aria-checked', String(was));
        if (kind === 'group' && groupNote && answer && typeof answer.note === 'string' && answer.note !== '') { write(groupNote, answer.note); groupNote.hidden = false; }
      }
      restart();
    });
  };
  wire(direct, 'direct'); wire(group, 'group');
  void ask();
})();
