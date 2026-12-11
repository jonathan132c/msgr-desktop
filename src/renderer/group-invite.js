'use strict';
// Group invite links (MSGR-15.5-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global, with NO
// authority of its own: window.msgr.invoke over groups.invite / groups.inviteSet / groups.inviteApproval / groups.join only (Approve
// and Refuse of a pending row are groups-members.js's). A group chat crosses as its opaque row ref; the main process re-checks the
// role against the stored roster for every change (a forged call by a non-admin answers forbidden with no request). Text is written
// with textContent; the link is shown in a readonly field the user can select (no clipboard authority here).
//   - #group-invite-row (the Desktop.dc.html details card's "Invite link" / "Approval on" row; "Approval off" or "Off" in the same
//     place) for the selected GROUP chat, re-read every pollMs while the page is visible (nothing asked while document.hidden, one
//     read at once on becoming visible) and after every answer. The admin-only #group-invite panel (hidden unless `manage`) shows
//     the link the main process minted on THIS computer, Create link (no link here) / Reset link / Turn off link, and the Admin
//     approval switch (role=switch, aria-checked). Reset and Turn off open the modal #group-invite-confirm first (Cancel focused,
//     Tab kept inside; Cancel, Escape and an untrusted OK send nothing); every other action acts only on a trusted click, ONE call
//     at a time.
//   - #group-join (beside New group) opens #group-join-dialog: a labelled link field, Cancel and Join; only a trusted Join sends ONE
//     groups.join. The answer is said once in #group-live and shown in #group-join-note (pending closes the dialog).
// Every answer is said once in #group-live (page level) and a failure also SHOWN in the non-live #group-invite-note until the next
// answer or chat switch. Signals: #group-invite data-state (none | ready), #group-invite-value data-polls.
(() => {
  const by = (id) => document.getElementById(id);
  const bridge = window.msgr, live = by('group-live'), rows = by('chat-rows'), valueNode = by('group-invite-value'), panel = by('group-invite');
  const linkField = by('group-invite-link'), create = by('group-invite-create'), reset = by('group-invite-reset'), disable = by('group-invite-disable');
  const approval = by('group-invite-approval'), inviteNote = by('group-invite-note'), confirm = by('group-invite-confirm');
  const confirmTitle = by('group-invite-confirm-title'), confirmCopy = by('group-invite-confirm-copy'), confirmCancel = by('group-invite-confirm-cancel'), confirmOk = by('group-invite-confirm-ok');
  const joinButton = by('group-join'), joinDialog = by('group-join-dialog'), joinLink = by('group-join-link'), joinNote = by('group-join-note');
  const joinCancel = by('group-join-cancel'), joinOk = by('group-join-ok');
  if (!bridge || !live || !rows || !valueNode || !panel || !linkField || !create || !reset || !disable || !approval || !inviteNote || !confirm || !confirmTitle
    || !confirmCopy || !confirmCancel || !confirmOk || !joinButton || !joinDialog || !joinLink || !joinNote || !joinCancel || !joinOk) return;
  const say = (text) => { live.textContent = ''; live.textContent = text; };
  const show = (node, text, warn = text !== '') => { node.textContent = text; node.hidden = text === ''; if (warn) node.dataset.warn = 'true'; else delete node.dataset.warn; };
  const common = { forbidden: 'Only admins can do that.', offline: 'Can’t reach the server. Nothing was changed. Try again.', unavailable: 'Groups aren’t available right now.',
    failed: 'Could not complete that. Try again.', gone: 'This group no longer exists.', stale: 'Someone changed this group first. Try again.',
    unchanged: 'Nothing to change.', invalid: 'That change can’t be made.' };
  const toldSet = Object.freeze({ ...common, saved: 'Done.' });
  // Join with link: pending / expired / full / invalid / offline are the ticket's copy (msgr-ios GroupInvitePreview where it has it); joined is renderer copy.
  const toldJoin = Object.freeze({ pending: 'Waiting for an admin to approve', expired: 'This invite has expired', full: 'This group is full',
    invalid: 'That isn’t a group invite link', offline: 'Couldn’t join. Try again.', unavailable: common.unavailable, failed: 'Couldn’t join. Try again.',
    joined: 'You joined the group. It appears here once a member sends you its key.' });
  const pollMs = 3000;
  let ref = '', busy = false, timerId = null, polls = 0, current = { found: false, manage: false, enabled: false, approval: false, link: '' }, pendingAction = '';

  const selected = () => { const r = Array.from(rows.children).find((x) => x.getAttribute('aria-selected') === 'true'); return r && r.dataset.kind === 'group' ? r.dataset.ref ?? '' : ''; };
  const paint = (a) => {
    current = a;
    const word = !a.found ? '' : a.manage && !a.enabled ? 'Off' : a.approval ? 'Approval on' : 'Approval off';
    valueNode.textContent = word;
    const showPanel = a.found && a.manage;
    panel.hidden = !showPanel; panel.dataset.state = showPanel ? 'ready' : 'none';
    linkField.hidden = !(showPanel && a.link !== ''); linkField.value = showPanel ? a.link : '';
    create.hidden = !(showPanel && !a.enabled); reset.hidden = !(showPanel && a.enabled); disable.hidden = !(showPanel && a.enabled);
    approval.setAttribute('aria-checked', String(a.approval)); approval.textContent = a.approval ? 'On' : 'Off';
    valueNode.dataset.polls = String(++polls);
  };
  const clear = () => paint({ found: false, manage: false, enabled: false, approval: false, link: '' });
  const load = async () => {
    const to = ref;
    if (to === '') return;
    const answer = await bridge.invoke('groups.invite', { ref: to }).catch(() => null);
    if (to !== ref) return;
    if (answer) paint(answer); // a rejected read keeps what is shown
  };
  const schedule = () => {
    if (timerId !== null) clearTimeout(timerId);
    timerId = setTimeout(() => { timerId = null; if (follow()) return; if (!document.hidden) void load().then(schedule); else schedule(); }, pollMs);
  };
  /** Follows the selected row; true when it moved to another chat (that chat's read is then already on its way, or there is none). */
  const follow = () => {
    const next = selected();
    if (next === ref) return false;
    ref = next; clear(); show(inviteNote, '');
    if (ref === '') { schedule(); return true; }
    void load().then(schedule);
    return true;
  };
  const run = async (channel, payload, copy, ok) => {
    if (busy || ref === '') return undefined;
    busy = true; panel.setAttribute('aria-busy', 'true');
    const r = await bridge.invoke(channel, payload).catch(() => null);
    busy = false; panel.removeAttribute('aria-busy');
    const state = r && Object.hasOwn(copy, r.state) ? r.state : 'failed';
    const text = state === 'saved' ? ok : copy[state];
    say(text); show(inviteNote, state === 'saved' ? '' : text);
    await load();
    return state;
  };
  create.addEventListener('click', (event) => { if (event.isTrusted === true) void run('groups.inviteSet', { ref, action: 'create' }, toldSet, 'Invite link created.'); });
  approval.addEventListener('click', (event) => {
    if (event.isTrusted !== true || busy) return;
    const on = approval.getAttribute('aria-checked') !== 'true';
    void run('groups.inviteApproval', { ref, on }, toldSet, on ? 'Admin approval is on.' : 'Admin approval is off.');
  });

  // Reset link / Turn off link and their one confirm (modal rules as groups-members.js's Leave group).
  const closeConfirm = (restore) => {
    const back = pendingAction === 'disable' ? disable : reset;
    pendingAction = ''; confirm.hidden = true; confirm.dataset.state = 'closed';
    if (restore) (back.hidden ? approval : back).focus();
  };
  const openConfirm = (action) => (event) => {
    if (event.isTrusted !== true || busy || ref === '' || !current.manage) return;
    pendingAction = action;
    confirmTitle.textContent = action === 'reset' ? 'Reset the invite link?' : 'Turn off the invite link?';
    confirmCopy.textContent = action === 'reset' ? 'The current link stops working and a new one is shown here.' : 'The current link stops working, and no new link is shown until you create one.';
    confirm.hidden = false; confirm.dataset.state = 'open'; confirmCancel.focus();
  };
  reset.addEventListener('click', openConfirm('reset'));
  disable.addEventListener('click', openConfirm('disable'));
  confirmCancel.addEventListener('click', () => closeConfirm(true));
  confirm.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); closeConfirm(true); return; }
    if (event.key === 'Tab') { event.preventDefault(); (document.activeElement === confirmCancel ? confirmOk : confirmCancel).focus(); }
  });
  confirmOk.addEventListener('click', async (event) => {
    const action = pendingAction;
    if (event.isTrusted !== true || action === '') { closeConfirm(true); return; } // only a trusted confirm acts
    closeConfirm(false);
    const done = action === 'reset' ? 'Invite link reset. The old link no longer works.' : 'Invite link turned off.';
    const state = await run('groups.inviteSet', { ref, action }, toldSet, done);
    (state === 'saved' && action === 'disable' ? create : state === 'saved' ? reset : action === 'disable' ? disable : reset).focus();
  });

  // Join with link and its dialog.
  const closeJoin = (restore) => { joinDialog.hidden = true; joinDialog.dataset.state = 'closed'; if (restore) joinButton.focus(); };
  joinButton.addEventListener('click', (event) => {
    if (event.isTrusted !== true) return;
    joinLink.value = ''; show(joinNote, '');
    joinDialog.hidden = false; joinDialog.dataset.state = 'open'; joinLink.focus();
  });
  joinCancel.addEventListener('click', () => closeJoin(true));
  joinDialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); closeJoin(true); return; }
    if (event.key === 'Enter' && event.target === joinLink && event.isTrusted === true) { event.preventDefault(); joinOk.click(); return; }
    if (event.key === 'Tab') {
      const order = [joinLink, joinCancel, joinOk], at = order.indexOf(document.activeElement), step = event.shiftKey ? -1 : 1;
      event.preventDefault(); order[(Math.max(at, 0) + step + order.length) % order.length].focus();
    }
  });
  joinOk.addEventListener('click', async (event) => {
    if (event.isTrusted !== true || busy) return; // only a trusted Join joins, ONE call at a time
    busy = true;
    const r = await bridge.invoke('groups.join', { link: joinLink.value.trim() }).catch(() => null);
    busy = false;
    const state = r && Object.hasOwn(toldJoin, r.state) ? r.state : 'failed';
    say(toldJoin[state]); joinDialog.dataset.answer = state;
    if (state === 'pending' || state === 'joined') { show(joinNote, ''); closeJoin(true); rows.dispatchEvent(new CustomEvent('msgr:chats-refresh')); } else { show(joinNote, toldJoin[state]); joinLink.focus(); }
  });
  rows.addEventListener('click', () => follow());
  rows.addEventListener('keydown', () => follow());
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ref !== '') void load(); });
  follow();
})();
