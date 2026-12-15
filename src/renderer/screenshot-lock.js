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
// Signals (attributes only): #conversation data-locked; #screenshot-lock-card data-state locked | none; #screenshot-banner data-state
// shown | none; each switch data-state idle | saving | refused; #screenshot-lock-card data-polls (statuses answered).
(() => {
  const by = (id) => document.getElementById(id);
  const rows = by('chat-rows'), conversation = by('conversation'), transcript = by('transcript'), composer = by('composer');
  const card = by('screenshot-lock-card'), title = by('screenshot-lock-title'), body = by('screenshot-lock-body'), banner = by('screenshot-banner');
  const direct = by('contact-profile-shots'), group = by('group-shots-switch'), groupBox = by('group-shots'), groupNote = by('group-shots-note');
  const bridge = window.msgr;
  if (!bridge || !rows || !transcript || !composer || !card || !title || !body || !banner) return;
  const pollMs = 1000;
  // What a lock hides (and shows again): the transcript's pieces and the composer's own wrappers, each only if THIS script hid it.
  const covered = [transcript, by('transcript-jump'), by('composer-quote'), by('composer-preview'), by('composer-note'), composer].filter((n) => n);
  const hiddenByUs = new Set();
  const str = (v) => (typeof v === 'string' ? v : '');
  const selectedRef = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true')?.dataset.ref ?? '';
  const write = (node, text) => { if (node && node.textContent !== text) node.textContent = text; };
  let asks = 0, polls = 0, timer = null, shown = '', status = null;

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
    paintSwitch(group, found && a.kind === 'group' && a.required, mayGroup);
    if (!mayGroup && groupNote && group?.dataset.state !== 'refused') { groupNote.hidden = true; write(groupNote, ''); }
    shown = ref;
  };
  const clear = () => { cover(false); paint('', null); };
  const arm = () => { if (timer === null && !document.hidden) timer = setTimeout(() => { timer = null; void ask(); }, pollMs); };
  const valid = (a) => a && typeof a === 'object' && typeof a.found === 'boolean' && (a.found === false || a.kind === 'direct' || a.kind === 'group');
  const ask = async () => {
    const ref = selectedRef(), mine = ++asks;
    if (ref === '') { if (shown !== '') clear(); arm(); return; }
    const a = await bridge.invoke('screenshots.status', { ref }).catch(() => null);
    if (mine !== asks || selectedRef() !== ref) return;
    // An answer this script cannot read keeps the chat as the main process last said it (never an invented unlock).
    if (valid(a)) { paint(ref, a); card.dataset.polls = String(++polls); }
    arm();
  };
  const restart = () => { if (timer !== null) { clearTimeout(timer); timer = null; } void ask(); };
  rows.addEventListener('click', () => { if (selectedRef() !== shown) { status = null; } restart(); });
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
