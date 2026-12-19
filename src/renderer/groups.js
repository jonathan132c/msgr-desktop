'use strict';
// Groups (MSGR-15.3-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global. Its only authority
// is window.msgr.invoke over chats.status / chats.contact (read-only: the picker's names and opaque per-launch contact refs) and
// groups.create / groups.info / groups.pickPicture / groups.edit; every person crosses as an opaque contact ref, a group chat as
// its opaque row ref, and the main process re-derives everything. Text is written with textContent only. Two surfaces:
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
// success, open, chat switch or input. Signals: #group-create data-state (open | closed) / data-answer / data-contacts (loading |
// ready | empty | failed, MSGR-11.212-DESKTOP); #group-info data-state (ready | none) / data-loads / data-answer.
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
    picked: 'New photo chosen. It is published when you save.', none: '', unsupported: 'Choose a JPEG or PNG photo.',
    // MSGR-6.15-DESKTOP: a HEIC photo is named, not told to choose another format (renderer copy; no artboard, a named gap).
    heic: 'HEIC photos aren’t supported. Choose a JPEG or PNG photo.',
    removing: 'The photo is removed when you save.', editRefused: 'That name or description can’t be saved. Nothing was changed.' });
  const tell = (state, fallback = 'failed') => say(told[state] ?? told[fallback]);

  // New group.
  const opener = by('group-new'), panel = by('group-create'), nameField = by('group-create-name'), filter = by('group-create-filter');
  const list = by('group-create-list'), empty = by('group-create-empty'), count = by('group-create-count'), submit = by('group-create-submit');
  const cancel = by('group-create-cancel'), closer = by('group-create-close'), compose = by('new-message'), pickerClose = by('picker-close');
  const createNote = by('group-create-note'), noMatch = by('group-create-nomatch'), svgNs = 'http://www.w3.org/2000/svg';
  const chosen = new Set();
  let creating = false, loadGen = 0;
  // MSGR-11.212-DESKTOP nit 5: a create in flight reads Creating… with aria-busy (renderer copy, no create-group artboard: named gap).
  const ready = () => {
    const n = chosen.size, named = (nameField?.value ?? '').trim() !== '';
    if (count) count.textContent = String(n);
    if (submit) {
      submit.disabled = creating || n === 0 || !named;
      submit.textContent = creating ? 'Creating…' : n === 0 ? 'Select people to add' : !named ? 'Name the group' : 'Create group';
      if (creating) submit.setAttribute('aria-busy', 'true'); else submit.removeAttribute('aria-busy');
    }
  };
  // MSGR-11.212-DESKTOP nit 3, declined: #group-create-filter's "Search name or username" is DesktopAddMembers.dc.html's copy
  // verbatim (the design of record; never invented over), while chats.contact answers only {schemaVersion, found, ref, name}, so
  // only names can match; matching usernames needs a widened reviewed capability, declined as MSGR-11.71 N3 was (chats.js).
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
  // MSGR-30.3-DESKTOP: a person row's avatar (initials, ref tint) is chats.js's ONE rule, asked over its synchronous msgr:avatar
  // event on #chat-requests as requests.js asks it (no global); without an answer the avatar is blank. The avatar is decorative
  // (aria-hidden) until mark() names it for a verified contact.
  const avatarOf = (ref, title) => {
    const detail = { ref, title, initials: '', tint: '' }, entry = by('chat-requests');
    if (entry) entry.dispatchEvent(new CustomEvent('msgr:avatar', { detail }));
    const avatar = document.createElement('span');
    avatar.className = detail.tint ? `avatar group-person-avatar tint-${detail.tint}` : 'avatar group-person-avatar';
    avatar.textContent = detail.initials; avatar.setAttribute('aria-hidden', 'true');
    return avatar;
  };
  // MSGR-11.212-DESKTOP nits 2 + 4: the contacts are asked in ONE parallel batch (chats.js's model; a not-found answer drops only
  // its own row), while loading the list is aria-busy and the non-live note says so, and a failed load (chats.status or any
  // chats.contact rejected / null) is shown and said as a failure, never as the empty copy, which only a successful empty answer shows.
  const load = async () => {
    const gen = ++loadGen; // a reopen mid-load starts a new generation; the old load stops before appending
    list.textContent = ''; chosen.clear(); empty.hidden = true;
    panel.dataset.contacts = 'loading'; list.setAttribute('aria-busy', 'true');
    if (createNote) { createNote.textContent = 'Loading contacts…'; createNote.hidden = false; delete createNote.dataset.warn; } // a state, no warn
    const s = await bridge.invoke('chats.status', {}).catch(() => null);
    if (gen !== loadGen) return;
    const total = s ? Math.min(s.contacts, 1000) : 0;
    const answers = await Promise.all(Array.from({ length: total }, (_, index) => bridge.invoke('chats.contact', { index }).catch(() => null)));
    if (gen !== loadGen || panel.hidden) return;
    const failed = s === null || answers.some((c) => c === null);
    for (const c of answers) {
      if (!c || c.found !== true) continue;
      const row = document.createElement('button');
      row.type = 'button'; row.className = 'group-person'; row.setAttribute('role', 'checkbox'); row.setAttribute('aria-checked', 'false');
      row.dataset.ref = c.ref; row.dataset.name = c.name || 'Unknown';
      const name = document.createElement('span'); name.className = 'group-person-name'; name.textContent = c.name || 'Unknown';
      const check = document.createElement('span'); check.className = 'group-check'; check.setAttribute('aria-hidden', 'true');
      check.appendChild(tick());
      // MSGR-30.3-DESKTOP: the artboard's 40 px avatar leads the row, wearing the verified badge for a contact chats.contact says is
      // verified (the shared component; an answer without `verified: true` shows none). The row's own name carries ", verified" once,
      // so the checkbox is never named twice by its content.
      // MSGR-11.243-DESKTOP nit 4 declined: the tint here is chats.js's answer for c.ref, so it can differ from the same person's chat-list
      // row. The only key the contact and the row share is the peer's aci, which never crosses IPC (no aci in any answer): c.ref is a
      // per-launch contact ref (an HMAC of the aci), a row's ref is its conversation's, and a contact may have no row; display names
      // are not unique. A shared tint key would widen chats.contact / chats.list and their contract, beyond this nit list.
      const avatar = avatarOf(c.ref, name.textContent);
      row.appendChild(avatar);
      window.msgrVerifiedBadge?.mark(avatar, c.verified === true, name.textContent);
      // MSGR-33.8-DESKTOP: the screenshot dot on a contact chats.contact says allows screenshots (after the badge it defers to).
      // The checkbox is named once too (its dot-bearing avatar is a named group), so the row's own label carries both facts.
      window.msgrShotsDot?.mark(avatar, c.allowsShots === true, name.textContent, 'hidden');
      if (c.verified === true || c.allowsShots === true) {
        row.setAttribute('aria-label', [name.textContent, c.verified === true ? 'verified' : '', c.allowsShots === true ? 'allows screenshots' : ''].filter((s) => s !== '').join(', '));
      }
      row.appendChild(name); row.appendChild(check);
      list.appendChild(row);
    }
    list.setAttribute('aria-busy', 'false');
    panel.dataset.contacts = failed ? 'failed' : list.children.length > 0 ? 'ready' : 'empty';
    empty.hidden = failed || list.children.length > 0;
    if (failed) {
      const text = list.children.length === 0 ? 'Contacts are unavailable right now. Close and try again.' : 'Some contacts could not be loaded.';
      note(createNote, text); say(text);
    } else note(createNote, '');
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
      creating = false; ready();
      const state = r && Object.hasOwn(told, r.state) ? r.state : 'failed';
      tell(state); panel.dataset.answer = state;
      if (state === 'created') close(true); else note(createNote, told[state]);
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
  const clear = () => { section.hidden = true; section.dataset.state = 'none'; edit.hidden = true; note(editNote, ''); };
  const show = async (force) => {
    const to = ref;
    if (to === '') return;
    const info = await bridge.invoke('groups.info', { ref: to }).catch(() => null);
    if (to !== ref) return;
    // MSGR-11.212-DESKTOP nit 6: a rejected invoke (caught to null: a transient IPC failure) keeps what is shown, mid-edit too (the
    // username.js MSGR-11.113 rule); only an ANSWERED not-found is authoritative and clears the section.
    if (!info) { section.dataset.loads = String(++loads); return; }
    if (info.found !== true) clear();
    else {
      members.textContent = info.membersLabel; role.textContent = roles[info.role] ?? ''; timer.textContent = info.timerLabel;
      photo.textContent = picture === 'new' ? 'New photo chosen' : picture === 'remove' ? 'Removed when you save' : pictures[info.picture] ?? '';
      edit.hidden = info.canEdit !== true; readonly.hidden = info.canEdit === true;
      if (force || !dirty) { editName.value = info.name; editAbout.value = info.about; dirty = false; }
      section.hidden = false; section.dataset.state = 'ready';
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
  follow();
})();
