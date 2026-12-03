'use strict';
// Groups (MSGR-15.3-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global. Its only authority
// is window.msgr.invoke over chats.status / chats.contact (read-only: the picker's names and opaque per-launch contact refs) and
// groups.create / groups.info / groups.pickPicture / groups.edit (and, MSGR-15.4-DESKTOP, groups.members / groups.member /
// groups.setRole / groups.removeMember / groups.setPermission / groups.leave, see the members block below); every person crosses
// as an opaque contact or member ref, a group chat as its opaque row ref, and the main process re-derives everything. Text is
// written with textContent only. Two surfaces:
//   - #group-create, opened from the New message picker's #group-new on a trusted click: a name field, a local filter and the
//     picker's contacts as role=checkbox rows (a trusted click toggles one); Create (#group-create-submit) is enabled with a name
//     and at least one person and sends ONE groups.create only on a trusted click, one at a time; Cancel / Close / Escape send
//     nothing and return focus to New message. A created group closes the panel (chats.js lists the new row on its next poll).
//   - #group-info in #details for the selected GROUP chat (#chat-rows): the members, role, timer and photo rows from groups.info,
//     re-read on a switch, after each answer and every refreshMs while the page is visible (paused while document.hidden). Edit
//     (#group-edit) is shown only while canEdit, and is no authority: the main process re-checks every edit (a forged one answers
//     forbidden). Choose photo / Remove photo / Save act only on a trusted click; Save sends ONE groups.edit with the picture
//     choice (keep | new | remove).
// Every answer is said once in #group-live, the one page-level polite status region (outside #details, which is hidden with no
// chat selected), and a failure is also SHOWN in the non-live #group-create-note / #group-edit-note (data-warn) until the next
// success, open, chat switch or input. Signals: #group-create data-state (open | closed) / data-answer; #group-info data-state
// (ready | none) / data-loads / data-answer.
(() => {
  const by = (id) => document.getElementById(id);
  const bridge = window.msgr, live = by('group-live');
  if (!bridge || !live) return;
  const say = (text) => { live.textContent = ''; live.textContent = text; };
  const note = (el, text) => {
    if (!el) return;
    el.textContent = text; el.hidden = text === '';
    if (text === '') delete el.dataset.warn; else el.dataset.warn = 'true';
  };
  const told = Object.freeze({
    created: 'Group created.', pending: 'Still creating the group you started. Press Create again to retry it.',
    offline: 'Can’t reach the server. The group wasn’t created yet. Press Create again to retry.',
    unconfirmed: 'The server didn’t confirm the group. It isn’t sent again, so no second group is made. Change the name or people to create a different group.',
    refused: 'That group can’t be created. Check the name and the people.', unavailable: 'Groups aren’t available right now.',
    failed: 'Could not complete that. Try again.',
    saved: 'Saved. Everyone in the group sees the change.', forbidden: 'Only admins can change this group’s info.',
    stale: 'Someone changed this group first. The latest info is shown; make your change again.',
    picture: 'Choose the photo again, then save.', upload: 'The photo couldn’t be uploaded. Nothing was changed. Try again.',
    picked: 'New photo chosen. It is published when you save.', none: '', unsupported: 'Choose a JPEG photo.',
    removing: 'The photo is removed when you save.', editRefused: 'That name or description can’t be saved. Nothing was changed.' });
  const tell = (state, fallback = 'failed') => say(told[state] ?? told[fallback]);

  // New group.
  const opener = by('group-new'), panel = by('group-create'), nameField = by('group-create-name'), filter = by('group-create-filter');
  const list = by('group-create-list'), empty = by('group-create-empty'), count = by('group-create-count'), submit = by('group-create-submit');
  const cancel = by('group-create-cancel'), closer = by('group-create-close'), compose = by('new-message'), pickerClose = by('picker-close');
  const createNote = by('group-create-note'), noMatch = by('group-create-nomatch'), svgNs = 'http://www.w3.org/2000/svg';
  const chosen = new Set();
  let creating = false, loadGen = 0;
  const ready = () => {
    const n = chosen.size, named = (nameField?.value ?? '').trim() !== '';
    if (count) count.textContent = String(n);
    if (submit) {
      submit.disabled = creating || n === 0 || !named;
      submit.textContent = n === 0 ? 'Select people to add' : !named ? 'Name the group' : 'Create group';
    }
  };
  const applyFilter = () => {
    const raw = (filter?.value ?? '').trim(), q = raw.toLowerCase(), people = Array.from(list.children);
    for (const row of people) row.hidden = q !== '' && !String(row.dataset.name).toLowerCase().includes(q);
    // DesktopAddMembers.dc.html's empty search state: No one matches "{{query}}".
    if (noMatch) { noMatch.hidden = !(people.length > 0 && people.every((row) => row.hidden)); noMatch.textContent = noMatch.hidden ? '' : `No one matches "${raw}"`; }
  };
  // The artboard's checked-box tick (a 14 px stroked path in --on-accent); groups.css shows it only in a checked row.
  const tick = () => {
    const svg = document.createElementNS(svgNs, 'svg'), path = document.createElementNS(svgNs, 'path');
    for (const [k, v] of [['width', '14'], ['height', '14'], ['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'],
      ['stroke-width', '2.8'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']]) svg.setAttribute(k, v);
    path.setAttribute('d', 'M5 12.5l4.5 4.5L19 7.5'); svg.appendChild(path);
    return svg;
  };
  const load = async () => {
    const gen = ++loadGen; // a reopen mid-load starts a new generation; the old loop stops appending
    list.textContent = ''; chosen.clear();
    const s = await bridge.invoke('chats.status', {}).catch(() => null);
    if (gen !== loadGen) return;
    const total = s ? Math.min(s.contacts, 1000) : 0;
    for (let index = 0; index < total; index++) {
      const c = await bridge.invoke('chats.contact', { index }).catch(() => null);
      if (gen !== loadGen) return;
      if (!c || c.found !== true || panel.hidden) break;
      const row = document.createElement('button');
      row.type = 'button'; row.className = 'group-person'; row.setAttribute('role', 'checkbox'); row.setAttribute('aria-checked', 'false');
      row.dataset.ref = c.ref; row.dataset.name = c.name || 'Unknown';
      const name = document.createElement('span'); name.className = 'group-person-name'; name.textContent = c.name || 'Unknown';
      const check = document.createElement('span'); check.className = 'group-check'; check.setAttribute('aria-hidden', 'true');
      check.appendChild(tick());
      row.appendChild(name); row.appendChild(check);
      list.appendChild(row);
    }
    empty.hidden = list.children.length > 0;
    applyFilter(); ready();
  };
  const close = (restore) => {
    if (panel.hidden) return;
    panel.hidden = true; panel.dataset.state = 'closed'; note(createNote, '');
    if (restore) compose?.focus();
  };
  if (opener && panel && nameField && filter && list && empty && submit && cancel && closer) {
    opener.addEventListener('click', (event) => {
      if (event.isTrusted !== true) return; // a script-made click opens nothing
      pickerClose?.click();
      nameField.value = ''; filter.value = ''; note(createNote, '');
      panel.hidden = false; panel.dataset.state = 'open';
      nameField.focus();
      void load();
    });
    list.addEventListener('click', (event) => {
      let row = event.target;
      while (row && row !== list && row.dataset?.ref === undefined) row = row.parentNode;
      if (!row || row === list || event.isTrusted !== true) return;
      if (chosen.has(row.dataset.ref)) chosen.delete(row.dataset.ref); else chosen.add(row.dataset.ref);
      row.setAttribute('aria-checked', String(chosen.has(row.dataset.ref)));
      ready();
    });
    nameField.addEventListener('input', ready);
    filter.addEventListener('input', applyFilter);
    cancel.addEventListener('click', () => { close(true); panel.dataset.answer = 'cancelled'; });
    closer.addEventListener('click', () => { close(true); panel.dataset.answer = 'cancelled'; });
    panel.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); close(true); panel.dataset.answer = 'cancelled'; } });
    submit.addEventListener('click', async (event) => {
      if (event.isTrusted !== true || creating || chosen.size === 0 || nameField.value.trim() === '') return;
      creating = true; ready();
      const r = await bridge.invoke('groups.create', { refs: [...chosen].join(' '), name: nameField.value }).catch(() => null);
      creating = false;
      const state = r && Object.hasOwn(told, r.state) ? r.state : 'failed';
      tell(state); panel.dataset.answer = state;
      if (state === 'created') close(true); else { note(createNote, told[state]); ready(); }
    });
  }

  // The details panel's group info.
  const section = by('group-info'), rows = by('chat-rows'), members = by('group-info-members'), role = by('group-info-role');
  const timer = by('group-info-timer'), photo = by('group-info-picture'), readonly = by('group-info-readonly'), edit = by('group-edit');
  const editName = by('group-edit-name'), editAbout = by('group-edit-about'), pickButton = by('group-edit-photo'), removeButton = by('group-edit-remove');
  const save = by('group-edit-save'), editNote = by('group-edit-note');
  if (!section || !rows || !members || !role || !timer || !photo || !readonly || !edit || !editName || !editAbout || !pickButton || !removeButton || !save) return;
  const refreshMs = 3000, roles = Object.freeze({ admin: 'Admin', member: 'Member', pending: 'Pending', none: 'Not a member' });
  const pictures = Object.freeze({ set: 'Set', none: 'None', unknown: 'Not checked yet' });
  let ref = '', loads = 0, timerId = null, dirty = false, picture = 'keep', saving = false;
  const selected = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true') ?? null;
  const clear = () => { section.hidden = true; section.dataset.state = 'none'; edit.hidden = true; note(editNote, ''); dropMembers(); };
  const show = async (force) => {
    const to = ref;
    if (to === '') return;
    const info = await bridge.invoke('groups.info', { ref: to }).catch(() => null);
    if (to !== ref) return;
    if (!info || info.found !== true) clear();
    else {
      members.textContent = info.membersLabel; role.textContent = roles[info.role] ?? ''; timer.textContent = info.timerLabel;
      photo.textContent = picture === 'new' ? 'New photo chosen' : picture === 'remove' ? 'Removed when you save' : pictures[info.picture] ?? '';
      edit.hidden = info.canEdit !== true; readonly.hidden = info.canEdit === true;
      if (force || !dirty) { editName.value = info.name; editAbout.value = info.about; dirty = false; }
      section.hidden = false; section.dataset.state = 'ready';
      await showMembers(to, force);
    }
    section.dataset.loads = String(++loads);
  };
  const schedule = () => {
    if (timerId !== null) clearTimeout(timerId);
    timerId = ref === '' ? null : setTimeout(() => {
      timerId = null;
      follow();
      if (!document.hidden) void show(false).then(schedule); else schedule(); // paused while hidden: nothing asked, the cadence kept
    }, refreshMs);
  };
  const follow = () => {
    const row = selected(), next = row && row.dataset.kind === 'group' ? row.dataset.ref ?? '' : '';
    if (next === ref) return;
    ref = next; dirty = false; picture = 'keep'; clear();
    if (ref !== '') void show(true).then(schedule); else schedule();
  };
  rows.addEventListener('click', () => follow());
  rows.addEventListener('keydown', () => follow());
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ref !== '') void show(false).then(schedule); });
  editName.addEventListener('input', () => { dirty = true; note(editNote, ''); });
  editAbout.addEventListener('input', () => { dirty = true; note(editNote, ''); });
  pickButton.addEventListener('click', async (event) => {
    if (event.isTrusted !== true || ref === '') return;
    const r = await bridge.invoke('groups.pickPicture', {}).catch(() => null);
    const state = r?.state ?? 'failed', shown = state === 'refused' ? 'unsupported' : state;
    if (state === 'picked') { picture = 'new'; dirty = true; }
    if (state !== 'none') tell(shown);
    if (state !== 'none') note(editNote, state === 'picked' ? '' : told[shown] ?? told.failed);
    void show(false);
  });
  removeButton.addEventListener('click', (event) => {
    if (event.isTrusted !== true || ref === '') return;
    picture = 'remove'; dirty = true; tell('removing');
    void show(false);
  });
  save.addEventListener('click', async (event) => {
    if (event.isTrusted !== true || ref === '' || saving) return;
    saving = true; save.disabled = true;
    const r = await bridge.invoke('groups.edit', { ref, name: editName.value, about: editAbout.value, picture }).catch(() => null);
    saving = false; save.disabled = false;
    const state = r && Object.hasOwn(told, r.state) ? r.state : 'failed';
    const shown = state === 'refused' ? 'editRefused' : state;
    tell(shown); section.dataset.answer = state; note(editNote, state === 'saved' ? '' : told[shown] ?? told.failed);
    if (state === 'saved' || state === 'stale') { picture = 'keep'; dirty = false; await show(true); }
  });

  // MSGR-15.4-DESKTOP: the members list, permissions and Leave group, under #group-info. Every member crosses as an opaque member
  // ref; admin actions are rendered only while groups.members says canManage (no authority: main re-checks every action). Rows
  // are re-read only when the answer's digest moves. One action in flight; trusted clicks only; each answer said once in #group-live
  // and a failure also SHOWN in #group-members-note. Leave opens ONE modal confirm (#group-leave-confirm, focus on Cancel, Tab kept
  // inside); Cancel / Escape / a script-made click send nothing and return focus to Leave group; only a trusted Leave sends ONE
  // groups.leave. Whenever this account is no longer on the roster (groups.members found false) every member row and name is
  // removed from the DOM. Signals: #group-members data-digest / data-answer; #group-leave-confirm data-state / data-answer.
  const membersBox = by('group-members'), memberList = by('group-members-list'), perms = by('group-perms'), membersNote = by('group-members-note');
  const leave = by('group-leave'), confirm = by('group-leave-confirm'), confirmName = by('group-leave-name');
  const confirmCancel = by('group-leave-cancel'), confirmOk = by('group-leave-ok');
  const roleWords = Object.freeze({ admin: 'Admin', member: 'Member', pending: 'Waiting for approval' });
  const permWords = Object.freeze({ sendMessages: 'Who can send', addMembers: 'Who can add members', editInfo: 'Who can edit info', pinMessages: 'Who can pin' });
  const levelWords = Object.freeze({ members: 'All members', admins: 'Only admins' });
  const memberTold = Object.freeze({
    saved: 'Saved. Everyone in the group sees the change.', unchanged: 'Nothing to change.', forbidden: 'Only admins can change members and permissions.',
    'sole-admin': 'Make someone else an admin first. A group with members needs an admin.', stale: 'Someone changed this group first. The latest members are shown; try again.',
    offline: 'Can’t reach the server. Nothing was changed. Try again.', refused: 'That change can’t be made. Nothing was changed.',
    unavailable: 'Groups aren’t available right now.', left: 'You left the group.', failed: 'Could not complete that. Try again.' });
  let shownDigest = '', shownManage = false, acting = false, leaveOpener = null;
  const node = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const action = (label, data) => { const b = node('button', 'devices-button group-member-action', label); b.type = 'button'; for (const [k, v] of Object.entries(data)) b.dataset[k] = v; return b; };
  function dropMembers() {
    if (!membersBox) return;
    memberList.textContent = ''; perms.textContent = ''; shownDigest = ''; membersBox.hidden = true; delete membersBox.dataset.digest;
  }
  async function showMembers(to, force) {
    if (!membersBox || !memberList || !perms || !leave) return;
    const m = await bridge.invoke('groups.members', { ref: to }).catch(() => null);
    if (to !== ref) return;
    if (!m || m.found !== true) { dropMembers(); return; }
    perms.textContent = '';
    for (const pair of String(m.permissions).split(' ')) {
      const [key, level] = pair.split(':'), row = node('div', 'details-row');
      row.setAttribute('role', 'listitem');
      row.appendChild(node('span', '', permWords[key] ?? key)); row.appendChild(node('span', 'details-value', levelWords[level] ?? level));
      if (m.canManage) row.appendChild(action(level === 'members' ? 'Only admins' : 'All members', { permission: key, level: level === 'members' ? 'admins' : 'members' }));
      perms.appendChild(row);
    }
    leave.hidden = m.canLeave !== true; membersBox.hidden = false;
    if (!force && m.digest === shownDigest && m.canManage === shownManage) return;
    const built = [];
    for (let index = 0; index < Math.min(m.count, 1000); index++) {
      const r = await bridge.invoke('groups.member', { ref: to, index }).catch(() => null);
      if (to !== ref) return;
      if (!r || r.found !== true) break;
      const row = node('div', 'group-member'), text = node('span', 'group-member-text');
      row.setAttribute('role', 'listitem'); row.dataset.memberRef = r.memberRef;
      text.appendChild(node('span', 'group-member-name', r.you ? 'You' : r.name));
      text.appendChild(node('span', 'group-member-role', roleWords[r.role] ?? ''));
      row.appendChild(text);
      if (m.canManage && !r.you) {
        if (r.role !== 'pending') row.appendChild(action(r.role === 'admin' ? 'Remove as admin' : 'Make admin', { memberRef: r.memberRef, role: r.role === 'admin' ? 'member' : 'admin' }));
        row.appendChild(action('Remove', { memberRef: r.memberRef, remove: 'true' }));
      }
      built.push(row);
    }
    memberList.textContent = '';
    for (const row of built) memberList.appendChild(row);
    shownDigest = m.digest; shownManage = m.canManage === true; membersBox.dataset.digest = m.digest;
  }
  const answered = async (r) => {
    const state = r && Object.hasOwn(memberTold, r.state) ? r.state : 'failed';
    say(memberTold[state]); membersBox.dataset.answer = state;
    note(membersNote, state === 'saved' || state === 'left' || state === 'unchanged' ? '' : memberTold[state]);
    await show(true);
  };
  const act = async (event, channel, payload) => {
    if (event.isTrusted !== true || ref === '' || acting) return;
    acting = true;
    try { await answered(await bridge.invoke(channel, { ref, ...payload }).catch(() => null)); } finally { acting = false; }
  };
  const targetButton = (event, box) => { let at = event.target; while (at && at !== box && at.localName !== 'button') at = at.parentNode; return at && at !== box ? at : null; };
  memberList?.addEventListener('click', (event) => {
    const b = targetButton(event, memberList);
    if (!b) return;
    if (b.dataset.remove === 'true') void act(event, 'groups.removeMember', { memberRef: b.dataset.memberRef });
    else void act(event, 'groups.setRole', { memberRef: b.dataset.memberRef, role: b.dataset.role });
  });
  perms?.addEventListener('click', (event) => { const b = targetButton(event, perms); if (b) void act(event, 'groups.setPermission', { permission: b.dataset.permission, level: b.dataset.level }); });
  const closeConfirm = (answer) => {
    confirm.hidden = true; confirm.dataset.state = 'closed'; confirm.dataset.answer = answer;
    (leaveOpener ?? leave).focus(); leaveOpener = null;
  };
  if (leave && confirm && confirmCancel && confirmOk) {
    leave.addEventListener('click', (event) => {
      if (event.isTrusted !== true || ref === '' || acting) return; // a script-made click opens nothing
      leaveOpener = leave;
      if (confirmName) confirmName.textContent = selected()?.dataset.title || 'this group';
      confirm.hidden = false; confirm.dataset.state = 'open';
      confirmCancel.focus();
    });
    confirmCancel.addEventListener('click', () => closeConfirm('cancelled'));
    confirm.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); closeConfirm('cancelled'); }
      else if (event.key === 'Tab') { event.preventDefault(); (document.activeElement === confirmCancel ? confirmOk : confirmCancel).focus(); }
    });
    confirmOk.addEventListener('click', async (event) => {
      if (event.isTrusted !== true || confirm.hidden || acting) return; // only a trusted Leave leaves
      const to = ref;
      closeConfirm('confirmed'); // focus back on Leave group BEFORE the round trip
      acting = true;
      let r = null;
      try { r = await bridge.invoke('groups.leave', { ref: to }).catch(() => null); } finally { acting = false; }
      if (r?.state === 'left') { dropMembers(); selected()?.focus?.(); }
      await answered(r);
    });
  }
  follow();
})();
