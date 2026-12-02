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
// Every answer is said once in #group-live, the one always-present polite status region. Signals: #group-create data-state
// (open | closed) / data-answer; #group-info data-state (ready | none) / data-loads / data-answer.
(() => {
  const by = (id) => document.getElementById(id);
  const bridge = window.msgr, live = by('group-live');
  if (!bridge || !live) return;
  const say = (text) => { live.textContent = ''; live.textContent = text; };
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
  const chosen = new Set();
  let creating = false;
  const ready = () => {
    const n = chosen.size, named = (nameField?.value ?? '').trim() !== '';
    if (count) count.textContent = String(n);
    if (submit) {
      submit.disabled = creating || n === 0 || !named;
      submit.textContent = n === 0 ? 'Select people to add' : !named ? 'Name the group' : 'Create group';
    }
  };
  const applyFilter = () => {
    const q = (filter?.value ?? '').trim().toLowerCase();
    for (const row of Array.from(list.children)) row.hidden = q !== '' && !String(row.dataset.name).toLowerCase().includes(q);
  };
  const load = async () => {
    list.textContent = ''; chosen.clear();
    const s = await bridge.invoke('chats.status', {}).catch(() => null);
    const total = s ? Math.min(s.contacts, 1000) : 0;
    for (let index = 0; index < total; index++) {
      const c = await bridge.invoke('chats.contact', { index }).catch(() => null);
      if (!c || c.found !== true || panel.hidden) break;
      const row = document.createElement('button');
      row.type = 'button'; row.className = 'group-person'; row.setAttribute('role', 'checkbox'); row.setAttribute('aria-checked', 'false');
      row.dataset.ref = c.ref; row.dataset.name = c.name || 'Unknown';
      const name = document.createElement('span'); name.className = 'group-person-name'; name.textContent = c.name || 'Unknown';
      const check = document.createElement('span'); check.className = 'group-check'; check.setAttribute('aria-hidden', 'true');
      row.appendChild(name); row.appendChild(check);
      list.appendChild(row);
    }
    empty.hidden = list.children.length > 0;
    applyFilter(); ready();
  };
  const close = (restore) => {
    if (panel.hidden) return;
    panel.hidden = true; panel.dataset.state = 'closed';
    if (restore) compose?.focus();
  };
  if (opener && panel && nameField && filter && list && empty && submit && cancel && closer) {
    opener.addEventListener('click', (event) => {
      if (event.isTrusted !== true) return; // a script-made click opens nothing
      pickerClose?.click();
      nameField.value = ''; filter.value = '';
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
      if (state === 'created') close(true); else ready();
    });
  }

  // The details panel's group info.
  const section = by('group-info'), rows = by('chat-rows'), members = by('group-info-members'), role = by('group-info-role');
  const timer = by('group-info-timer'), photo = by('group-info-picture'), readonly = by('group-info-readonly'), edit = by('group-edit');
  const editName = by('group-edit-name'), editAbout = by('group-edit-about'), pickButton = by('group-edit-photo'), removeButton = by('group-edit-remove');
  const save = by('group-edit-save');
  if (!section || !rows || !members || !role || !timer || !photo || !readonly || !edit || !editName || !editAbout || !pickButton || !removeButton || !save) return;
  const refreshMs = 3000, roles = Object.freeze({ admin: 'Admin', member: 'Member', pending: 'Pending', none: 'Not a member' });
  const pictures = Object.freeze({ set: 'Set', none: 'None', unknown: 'Set on another device' });
  let ref = '', loads = 0, timerId = null, dirty = false, picture = 'keep', saving = false;
  const selected = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true') ?? null;
  const clear = () => { section.hidden = true; section.dataset.state = 'none'; edit.hidden = true; };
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
  editName.addEventListener('input', () => { dirty = true; });
  editAbout.addEventListener('input', () => { dirty = true; });
  pickButton.addEventListener('click', async (event) => {
    if (event.isTrusted !== true || ref === '') return;
    const r = await bridge.invoke('groups.pickPicture', {}).catch(() => null);
    const state = r?.state ?? 'failed';
    if (state === 'picked') { picture = 'new'; dirty = true; }
    if (state !== 'none') tell(state === 'refused' ? 'unsupported' : state);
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
    tell(state === 'refused' ? 'editRefused' : state); section.dataset.answer = state;
    if (state === 'saved' || state === 'stale') { picture = 'keep'; dirty = false; await show(true); }
  });
  follow();
})();
