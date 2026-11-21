'use strict';
// Message requests (MSGR-13.6-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority is the
// frozen window.msgr.invoke bridge over chats.requests, chats.request, chats.accept and (MSGR-15.8-DESKTOP) chats.report (no
// aci, number, hash or key crosses: a request is its opaque row ref, title, kind and whether Accept applies). The message-
// request summary row chats.js keeps (#chat-requests, "1 message request") opens the separate requests list (#requests): each
// request is a row with the chat row's avatar and name ("Unknown" without a title) and, for a direct request, an Accept button
// and (MSGR-15.8-DESKTOP) a Report button. Opening, reading and closing the list send nothing anywhere (the main process
// answers from the encrypted store); only Accept and Report write, both applied locally and synced to this account's other
// devices, never sent to the requester. An accepted request leaves the list (chats.js shows it among the chats on its next
// poll); one that is no longer a request (accepted elsewhere, gone) is dropped with a note, and a failed Accept keeps the row
// with the reason. Escape or Close returns focus to the summary row (MSGR-11.78-DESKTOP: to New message once chats.js hid that
// row, the last request accepted); one Accept or Report runs at a time (MSGR-11.78-DESKTOP: while an Accept is in flight every
// Accept is disabled and #request-rows aria-busy, re-enabled once it is answered or failed). Text is written with textContent
// only. Signal: #requests data-state once per list step.
// MSGR-15.8-DESKTOP Report (the iOS request panel's "Report", msgr-ios ConversationPresenter): only a TRUSTED click on a row's
// Report opens the modal #report-confirm (naming the sender; its copy discloses what happens; focus on Cancel, Tab stays
// inside). Cancel or Escape closes it, sends NOTHING and returns focus to that Report button; only a trusted click on its
// Report sends ONE chats.report for the ref the dialog was opened on. The outcome is said in #requests-note with the iOS copy:
// "Blocked and removed. Reports stay on this device for now." (reportedText) or "Could not complete that. Try again."
// (requestActionFailedText); after a failed one focus returns to that Report (MSGR-11.111-DESKTOP; the first remaining
// Accept, else Close, when its row is gone). Signals: #report-confirm data-state (open | closed) and data-answer (cancelled | done | stale |
// failed). Named gap: no report artboard; the dialog reuses the folder delete confirm (workspace.css .folder-confirm).
// MSGR-15.7-DESKTOP Block: a direct request also gets button.request-block (the iOS "Block"); block.js owns what it does (its
// ONE #block-confirm, trusted clicks only, chats.block); this script only renders it and re-reads an open list when block.js
// moves #block-confirm data-acted. Blocking a request acknowledges nothing to the sender.
(() => {
  const by = (id) => document.getElementById(id);
  const entry = by('chat-requests'), panel = by('requests'), rows = by('request-rows'), note = by('requests-note'), dismiss = by('requests-close');
  const bridge = window.msgr;
  if (!bridge || !entry || !panel || !rows || !note || !dismiss) return;
  const confirmBox = by('report-confirm'), confirmName = by('report-name'), confirmCancel = by('report-cancel'), confirmOk = by('report-ok');
  const reportable = Boolean(confirmBox && confirmName && confirmCancel && confirmOk);
  // MSGR-15.7-DESKTOP: block.js's confirm; a direct request's Block opens it, and an answered block reloads this list.
  const blockBox = by('block-confirm'), blockable = Boolean(blockBox);
  const reportedText = 'Blocked and removed. Reports stay on this device for now.', failedText = 'Could not complete that. Try again.';
  // MSGR-11.78-DESKTOP nit 3 (this tint table, initials() and the row tint duplicate chats.js's tints / initials() / tint())
  // DECLINED, kept as is: each renderer script is a self-contained wrapper that adds no global, so sharing them would need a new
  // shared-global script (as update-offer.js) wired into index.html, security.test.mjs's reviewed script list and the lint list,
  // a second thesis beyond this fast-follow's fixes; the duplicated rule is a few lines and the avatar must match chats.js's.
  const tints = ['', 'orange', 'green', 'blue', 'purple'];
  const el = (tag, cls) => { const n = document.createElement(tag); n.className = cls; return n; };
  const count = (n) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(500, Math.round(n))) : 0);
  const initials = (title) => {
    const words = title.split(/\s+/).filter((w) => w !== ''), first = (w) => (w === undefined ? '' : Array.from(w)[0].toUpperCase());
    return words.length > 1 ? first(words[0]) + first(words[words.length - 1]) : first(words[0]);
  };
  const say = (text) => { note.hidden = text === ''; note.textContent = text; };
  let session = null, accepting = false;
  const asking = { ref: null, title: '', opener: null };

  const row = (r) => {
    const title = typeof r.title === 'string' && r.title !== '' ? r.title : 'Unknown', tint = tints[parseInt(r.ref.slice(-2), 16) % tints.length] || '';
    const item = el('div', 'request-row'), avatar = el('span', tint ? `avatar tint-${tint}` : 'avatar'), name = el('span', 'request-row-name');
    item.setAttribute('role', 'listitem'); item.dataset.ref = r.ref; item.dataset.title = title;
    avatar.setAttribute('aria-hidden', 'true'); avatar.textContent = initials(title); name.textContent = title;
    item.append(avatar, name);
    if (r.acceptable === true) {
      const accept = el('button', 'button-accent request-accept'); accept.type = 'button'; accept.textContent = 'Accept';
      accept.setAttribute('aria-label', `Accept ${title}`); accept.addEventListener('click', () => { void acceptOne(item, accept); });
      item.append(accept);
      // Report applies to the same direct requests Accept does (a group request has neither here).
      if (reportable) {
        const report = el('button', 'devices-button request-report'); report.type = 'button'; report.textContent = 'Report';
        report.setAttribute('aria-label', `Report ${title}`); report.setAttribute('aria-haspopup', 'dialog');
        report.addEventListener('click', (event) => { if (event.isTrusted === true) askReport(item, report); });
        item.append(report);
      }
      // MSGR-15.7-DESKTOP: Block (the iOS request sheet's "Block"); block.js opens its confirm on a trusted click of it.
      if (blockable) {
        const block = el('button', 'devices-button request-block'); block.type = 'button'; block.textContent = 'Block';
        block.setAttribute('aria-label', `Block ${title}`); block.setAttribute('aria-haspopup', 'dialog');
        item.append(block);
      }
    }
    return item;
  };
  /** Loads the list: one chats.requests, then every chats.request of that snapshot in one parallel batch. */
  const load = async (state, message = '') => {
    const mine = session;
    const s = await bridge.invoke('chats.requests', {}).catch(() => null);
    const answers = s === null || s.linked !== true ? [] : await Promise.all(Array.from({ length: count(s.count) },
      (_, index) => bridge.invoke('chats.request', { index }).catch(() => null)));
    if (session !== mine || mine === null) return;
    const list = answers.filter((r) => r && r.found === true && typeof r.ref === 'string' && /^[0-9a-f]{32}$/.test(r.ref));
    rows.replaceChildren(...list.map(row));
    const failed = s === null || answers.length !== list.length;
    if (failed) say(list.length === 0 ? 'Message requests are unavailable right now. Close and try again.' : 'Some requests could not be loaded.');
    else say([message, list.length === 0 ? 'No message requests.' : ''].filter((t) => t !== '').join(' '));
    panel.dataset.state = failed ? 'unavailable' : state;
  };
  const open = async () => {
    if (!panel.hidden) return;
    session = {}; rows.replaceChildren(); say('');
    panel.hidden = false; entry.setAttribute('aria-expanded', 'true');
    dismiss.focus();
    await load('ready');
  };
  const close = () => {
    if (panel.hidden) return;
    closeConfirm(false);
    session = null; panel.hidden = true; entry.setAttribute('aria-expanded', 'false'); rows.replaceChildren(); say('');
    // MSGR-11.78-DESKTOP: once the last request was accepted chats.js hides the summary row (display: none drops focus()), so
    // the keyboard goes to the chat list's New message instead.
    const compose = by('new-message');
    (entry.hidden && compose && !compose.disabled ? compose : entry).focus();
    panel.dataset.state = 'closed';
  };
  /** Keep the keyboard in the list: the first remaining request's Accept, else Close. */
  const refocus = () => {
    const accepts = [...rows.children].map((n) => [...n.children].find((c) => c.tagName === 'BUTTON')).filter(Boolean);
    (accepts[0] ?? dismiss).focus();
  };
  /** MSGR-11.78-DESKTOP: while an Accept is in flight every Accept is disabled (the muted :disabled look) and the list aria-busy. */
  const busy = (on) => {
    for (const n of [...rows.children]) for (const c of [...n.children]) if (/\brequest-accept\b/.test(c.className)) c.disabled = on;
    if (on) rows.setAttribute('aria-busy', 'true'); else rows.removeAttribute('aria-busy');
  };
  async function acceptOne(item, button) {
    if (accepting || session === null) return;
    accepting = true; busy(true);
    try {
      const r = await bridge.invoke('chats.accept', { ref: item.dataset.ref }).catch(() => null);
      if (session === null) return;
      if (r === null) {
        say(`Couldn't accept ${item.dataset.title}. Try again.`); panel.dataset.state = 'failed';
        // The row is kept (no reload): disabling the focused Accept dropped its focus, so it gets it back.
        busy(false); if (rows.contains(button)) button.focus();
        return;
      }
      await load(r.done === true ? 'accepted' : 'stale', r.done === true ? `${item.dataset.title} moved to your chats.` : `${item.dataset.title} is no longer a request.`);
      refocus();
    } finally { accepting = false; busy(false); }
  }
  // Report's confirm: nothing is sent until a trusted click on its Report button; Cancel / Escape send nothing.
  function askReport(item, opener) {
    if (accepting || session === null || asking.ref !== null) return;
    asking.ref = item.dataset.ref; asking.title = item.dataset.title; asking.opener = opener;
    confirmName.textContent = item.dataset.title; confirmBox.hidden = false; confirmBox.dataset.state = 'open';
    confirmCancel.focus();
  }
  function closeConfirm(restore) {
    if (!reportable || asking.ref === null) return;
    const opener = asking.opener;
    asking.ref = null; asking.title = ''; asking.opener = null; confirmBox.hidden = true; confirmBox.dataset.state = 'closed';
    if (restore) opener?.focus();
  }
  const cancelReport = () => { if (asking.ref === null) return; closeConfirm(true); confirmBox.dataset.answer = 'cancelled'; };
  async function reportOne(event) {
    if (event.isTrusted !== true || asking.ref === null || accepting || session === null) return; // a script-made click reports nothing
    const { ref, title, opener } = asking;
    closeConfirm(false);
    accepting = true;
    try {
      const r = await bridge.invoke('chats.report', { ref }).catch(() => null);
      if (session === null) return;
      if (r === null) {
        say(failedText); panel.dataset.state = 'failed';
        // MSGR-11.111-DESKTOP: the hidden confirm held the focus; give it back to the row's Report (kept: no reload), else the list.
        if (opener && rows.contains(opener)) opener.focus(); else refocus();
        confirmBox.dataset.answer = 'failed'; return;
      }
      await load(r.done === true ? 'reported' : 'stale', r.done === true ? reportedText : `${title} is no longer a request.`);
      confirmBox.dataset.answer = r.done === true ? 'done' : 'stale';
      refocus();
    } finally { accepting = false; }
  }
  entry.addEventListener('click', () => { if (panel.hidden) void open(); else close(); });
  dismiss.addEventListener('click', close);
  panel.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); close(); } });
  if (reportable) {
    confirmCancel.addEventListener('click', cancelReport);
    // As the folder confirm: only Escape and Tab are handled; Enter / Space activate the focused button natively (a trusted click).
    confirmBox.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); cancelReport(); return; }
      if (event.key === 'Tab') { event.preventDefault(); (event.target === confirmCancel ? confirmOk : confirmCancel).focus(); }
    });
    confirmOk.addEventListener('click', (event) => { void reportOne(event); });
  }
  // MSGR-15.7-DESKTOP: each answered Block / Unblock (block.js moves #block-confirm data-acted) re-reads an open list; a blocked
  // request leaves it (block.js says the answer in #block-live).
  if (blockable && typeof MutationObserver === 'function') new MutationObserver(() => {
    if (session !== null && !accepting) void load('blocked').then(refocus);
  }).observe(blockBox, { attributeFilter: ['data-acted'] });
})();
