'use strict';
// Add members (MSGR-15.6-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global. Its only
// authority is window.msgr.invoke over groups.addCandidates / groups.addMembers; a group chat crosses as its opaque row ref, a person
// only as the opaque per-launch person ref groups.addCandidates handed out (the SAME ref for a person on both tabs), and the main
// process re-derives everything (a forged Confirm from an account that may not add answers forbidden there, with no request). Text is
// written with textContent only. The design of record is design/exports/DesktopAddMembers.dc.html (values: groups.css --gr-add-*).
//   - #group-add (in #group-members' header, shown by groups-members.js only while groups.members says `add`) opens #group-add-dialog on
//     a trusted click: ONE groups.addCandidates for the selected group, the dialog aria-busy meanwhile. A failed read is SHOWN in
//     #group-add-note; an answer with allowed false closes it and says "Only admins can add members now".
//   - ONE `selected` Set of person refs shared by both tabs (Recent chats / Contacts, role=tab): a tab switch redraws the rows from the same
//     answer, so every check persists. A person already in the group is a disabled row (aria-disabled, aria-checked true) that a click
//     leaves alone. The search field filters the shown tab locally (names only); the Selected pane lists a chip with Remove <first
//     name> per pick. Confirm reads Select people to add (disabled) / Add 1 person / Add N people.
//   - Cancel, Close and Escape send nothing, clear the selection and return focus to #group-add; Tab stays inside the dialog. An
//     untrusted Confirm only closes. Only a trusted Confirm sends ONE groups.addMembers {ref, refs}, one at a time. `added` shows the
//     done panel ("N people added", `The group now shows "<You added ...>".`: the sentence is main's own notice) and refreshes the chat
//     list; any other answer is said and SHOWN in #group-add-note and keeps the picks (stale also re-reads the people).
//   - Revocation: groups-members.js's `msgr:group-members` {ref, add} (its 3 s read) closes an open dialog when this account may no
//     longer add or another group is selected, and a Confirm on a closed dialog sends nothing; the guarantee is the main process's
//     re-check of the stored roster, this is only the courtesy. A lost permission (this event or an allowed:false answer) is also SHOWN
//     in #group-members-note, and focus moves to #group-add when still shown, else to the Members heading.
//   - MSGR-11.247-DESKTOP: the tablist follows the ARIA tabs pattern (roving tabindex, arrows / Home / End), the subtitle counts members as
//     groups.info does (a pending member excluded), and the dialog's accessible name is "Add members to <group>" (aria-label set at open,
//     aria-labelledby removed). index.html is deliberately NOT edited: the dialog is hidden until open() runs, and index.html is a digest
//     source of six retained evidence sets, so a markup edit would force six Electron producer reruns for an attribute swap.
// Every answer is said once in #group-live. Signals: #group-add-dialog data-state (open | closed | done) / data-tab (recent | contacts) /
// data-selected (count) / data-answer; the rows' aria-checked / aria-disabled.
(() => {
  const by = (id) => document.getElementById(id);
  const bridge = window.msgr, live = by('group-live'), region = by('group-members'), addButton = by('group-add'), dialog = by('group-add-dialog');
  const list = by('group-add-list'), filter = by('group-add-filter'), noMatch = by('group-add-nomatch'), footnote = by('group-add-footnote');
  const tabRecent = by('group-add-tab-recent'), tabContacts = by('group-add-tab-contacts'), count = by('group-add-count'), chips = by('group-add-chips');
  const hint = by('group-add-hint'), cancel = by('group-add-cancel'), confirm = by('group-add-confirm'), closer = by('group-add-close');
  const note = by('group-add-note'), subtitle = by('group-add-subtitle'), picking = by('group-add-picking'), done = by('group-add-done');
  const doneTitle = by('group-add-done-title'), doneCopy = by('group-add-done-copy'), more = by('group-add-more'), back = by('group-add-back');
  const rows = by('chat-rows'), roster = by('group-members-list'), memberNote = by('group-members-note'), membersTitle = by('group-members-title');
  if (!bridge || !live || !region || !addButton || !dialog || !list || !filter || !noMatch || !footnote || !tabRecent || !tabContacts || !count || !chips
    || !hint || !cancel || !confirm || !closer || !note || !subtitle || !picking || !done || !doneTitle || !doneCopy || !more || !back || !rows || !roster
    || !memberNote || !membersTitle) return;
  const svgNs = 'http://www.w3.org/2000/svg';
  const say = (text) => { live.textContent = ''; live.textContent = text; };
  const show = (text) => { note.textContent = text; note.hidden = text === ''; if (text === '') delete note.dataset.warn; else note.dataset.warn = 'true'; };
  // msgr-ios AddMembersPresenter's copy (notAllowed, failed), the artboard's own strings, and groups-members.js's stale line.
  const told = Object.freeze({
    forbidden: 'Only admins can add members now', offline: 'Could not add people. Check your connection and try again.',
    failed: 'Could not add people. Check your connection and try again.', unavailable: 'Could not add people. Check your connection and try again.',
    invalid: 'Could not add people. Check your connection and try again.',
    stale: 'Someone changed this group first. The latest members are shown; try again.', loadFailed: 'Could not load people to add.' });
  let known = { ref: '', add: false }, dialogRef = '', people = [], tab = 'recent', query = '', busy = false, generation = 0;
  const selected = new Set();

  const first = (name) => String(name).trim().split(/\s+/)[0] || 'Unknown';
  const initials = (name) => String(name).trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => Array.from(w)[0].toUpperCase()).join('') || '?';
  const tint = (name) => Array.from(String(name)).reduce((sum, c) => sum + c.codePointAt(0), 0) % 4;
  const tick = () => {
    const svg = document.createElementNS(svgNs, 'svg'), path = document.createElementNS(svgNs, 'path');
    for (const [k, v] of [['width', '14'], ['height', '14'], ['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'],
      ['stroke-width', '2.8'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']]) svg.setAttribute(k, v);
    path.setAttribute('d', 'M5 12.5l4.5 4.5L19 7.5'); svg.appendChild(path);
    return svg;
  };
  // MSGR-33.8-DESKTOP: a person who allows screenshots wears shots-dot.js's dot (main's `allowsShots`, as groups.js:121 marks it).
  const tile = (p, className) => {
    const t = document.createElement('span');
    t.className = className; t.dataset.tint = String(tint(p.name)); t.textContent = initials(p.name); t.setAttribute('aria-hidden', 'true');
    window.msgrShotsDot?.mark(t, p.allowsShots === true, p.name, 'hidden');
    return t;
  };
  // One Map from person ref to person per answer, so a click or a tab switch never scans the whole list per pick.
  let index = new Map();
  const setPeople = (next) => { people = next; index = new Map(next.map((p) => [p.ref, p])); };
  const byRef = (ref) => index.get(ref) ?? null;
  /** Lost add permission: close, and say it where a sighted user sees it (#group-members-note), focus on a visible, stable target. */
  const revoked = () => {
    shut(false); say(told.forbidden); dialog.dataset.answer = 'forbidden';
    memberNote.textContent = told.forbidden; memberNote.hidden = false; memberNote.dataset.warn = 'true';
    if (!addButton.hidden) { addButton.focus(); return; }
    membersTitle.setAttribute('tabindex', '-1'); membersTitle.focus();
  };

  /** The Confirm label and the Selected pane, from the one selection. */
  const paint = () => {
    const n = selected.size;
    count.textContent = String(n); dialog.dataset.selected = String(n);
    confirm.disabled = busy || n === 0;
    confirm.textContent = n === 0 ? 'Select people to add' : n === 1 ? 'Add 1 person' : `Add ${n} people`;
    hint.hidden = n > 0;
    chips.textContent = '';
    for (const ref of selected) {
      const p = byRef(ref);
      if (!p) continue;
      const chip = document.createElement('div'); chip.className = 'group-add-chip'; chip.dataset.ref = ref;
      const name = document.createElement('span'); name.className = 'group-add-chip-name'; name.textContent = p.name;
      const remove = document.createElement('button');
      remove.type = 'button'; remove.className = 'group-add-remove'; remove.dataset.ref = ref; remove.setAttribute('aria-label', `Remove ${first(p.name)}`);
      remove.appendChild(removeIcon());
      const avatar = tile(p, 'group-add-chip-tile');
      if (avatar.dataset.shots === 'true') name.setAttribute('aria-hidden', 'true'); // the dotted tile already names the person once (profile.js memberRow)
      chip.appendChild(avatar); chip.appendChild(name); chip.appendChild(remove);
      chips.appendChild(chip);
    }
  };
  const removeIcon = () => {
    const svg = document.createElementNS(svgNs, 'svg'), path = document.createElementNS(svgNs, 'path');
    for (const [k, v] of [['width', '14'], ['height', '14'], ['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'],
      ['stroke-width', '2.2'], ['stroke-linecap', 'round']]) svg.setAttribute(k, v);
    path.setAttribute('d', 'M6 6l12 12M18 6L6 18'); svg.appendChild(path); svg.setAttribute('aria-hidden', 'true');
    return svg;
  };
  /** The shown tab's rows (filtered by the search field) from the one answer; a member's row is disabled and checked. */
  const render = () => {
    const q = query.trim().toLowerCase();
    list.textContent = '';
    let shown = 0;
    for (const p of people.filter((x) => x.tab === tab)) {
      if (q !== '' && !p.name.toLowerCase().includes(q)) continue;
      const row = document.createElement('button');
      row.type = 'button'; row.className = 'group-person group-add-person'; row.setAttribute('role', 'checkbox'); row.dataset.ref = p.ref;
      row.setAttribute('aria-checked', String(p.member || selected.has(p.ref)));
      row.setAttribute('aria-disabled', String(p.member));
      const text = document.createElement('span'); text.className = 'group-add-text';
      const name = document.createElement('span'); name.className = 'group-person-name'; name.textContent = p.name;
      const line = document.createElement('span'); line.className = 'group-add-line'; line.textContent = p.line;
      text.appendChild(name); text.appendChild(line);
      const check = document.createElement('span'); check.className = 'group-check'; check.setAttribute('aria-hidden', 'true'); check.appendChild(tick());
      if (p.allowsShots === true) row.setAttribute('aria-label', `${p.name}, ${p.line}, allows screenshots`);
      row.appendChild(tile(p, 'group-add-tile')); row.appendChild(text); row.appendChild(check);
      list.appendChild(row); shown++;
    }
    noMatch.hidden = !(shown === 0 && people.some((x) => x.tab === tab) && q !== ''); noMatch.textContent = noMatch.hidden ? '' : `No one matches "${query.trim()}"`;
    footnote.hidden = tab !== 'contacts';
    dialog.dataset.tab = tab;
    tabRecent.setAttribute('aria-selected', String(tab === 'recent')); tabContacts.setAttribute('aria-selected', String(tab === 'contacts'));
    tabRecent.setAttribute('tabindex', tab === 'recent' ? '0' : '-1'); tabContacts.setAttribute('tabindex', tab === 'contacts' ? '0' : '-1'); // roving tabindex
  };
  const showPicking = () => { picking.hidden = false; done.hidden = true; dialog.dataset.state = 'open'; };
  // The group's member count as groups.info says it (groups.ts: a pending member is not counted); groups-members.js stamps each row's role.
  const memberLabel = () => { const n = Array.from(roster.children).filter((li) => li.dataset.role !== 'pending').length; return n === 1 ? '1 member' : `${n} members`; };
  const selectedRow = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true') ?? null;

  /** ONE groups.addCandidates for `dialogRef`; false when the dialog is no longer the one that asked. */
  const load = async () => {
    const gen = ++generation, to = dialogRef;
    busy = true; list.setAttribute('aria-busy', 'true'); dialog.setAttribute('aria-busy', 'true'); paint();
    const answer = await bridge.invoke('groups.addCandidates', { ref: to }).catch(() => null);
    if (gen !== generation) return false;
    busy = false; list.removeAttribute('aria-busy'); dialog.removeAttribute('aria-busy');
    if (answer && answer.found === true && answer.allowed === false) { revoked(); return false; }
    if (!answer || answer.found !== true) { setPeople([]); show(told.loadFailed); say(told.loadFailed); dialog.dataset.answer = 'failed'; render(); paint(); return false; }
    setPeople(answer.rows.map((r) => ({ ref: r.ref, name: r.name, line: r.line, tab: r.tab, member: r.member === true, allowsShots: r.allowsShots === true })));
    for (const ref of [...selected]) { const p = byRef(ref); if (!p || p.member) selected.delete(ref); }
    show(''); render(); paint();
    return true;
  };
  const shut = (restore) => {
    generation++; busy = false; dialogRef = ''; setPeople([]); query = ''; tab = 'recent'; selected.clear();
    dialog.hidden = true; dialog.dataset.state = 'closed'; dialog.removeAttribute('aria-busy');
    list.textContent = ''; chips.textContent = ''; filter.value = ''; show(''); dialog.dataset.selected = '0'; dialog.dataset.tab = 'recent';
    if (restore) addButton.focus();
  };
  const open = (ref) => {
    dialogRef = ref; setPeople([]); query = ''; tab = 'recent'; selected.clear(); filter.value = ''; show(''); delete dialog.dataset.answer;
    const title = selectedRow()?.dataset.title || 'Unknown';
    subtitle.textContent = `${title} · ${memberLabel()}`;
    dialog.setAttribute('aria-label', `Add members to ${title}`); dialog.removeAttribute('aria-labelledby'); // aria-labelledby would win over the group-naming label
    showPicking(); dialog.hidden = false; render(); paint();
    filter.focus();
    return load();
  };

  addButton.addEventListener('click', (event) => {
    // A script-made click opens nothing; neither does one while the roster is not ready or says this account may not add (the button is hidden then).
    if (event.isTrusted !== true || busy || dialog.dataset.state !== 'closed' || region.dataset.state !== 'ready' || region.dataset.add !== 'true'
      || known.ref === '' || !known.add) return;
    void open(known.ref);
  });
  region.addEventListener('msgr:group-members', (event) => {
    known = { ref: String(event.detail?.ref ?? ''), add: event.detail?.add === true };
    if (dialog.dataset.state !== 'closed' && (!known.add || known.ref !== dialogRef)) {
      if (!known.add && known.ref === dialogRef) revoked(); else shut(false);
    }
  });
  const switchTab = (next) => { tab = next; render(); paint(); };
  tabRecent.addEventListener('click', () => switchTab('recent'));
  tabContacts.addEventListener('click', () => switchTab('contacts'));
  // ARIA tabs pattern (MSGR-11.247-DESKTOP nit 4): arrows (wrapping) / Home / End move to a tab and select it at once (a switch is a cheap local
  // redraw of the same answer, the selection persists); only the selected tab is in the Tab order (render()'s roving tabindex).
  tabRecent.parentNode.addEventListener('keydown', (event) => {
    const next = event.key === 'ArrowLeft' || event.key === 'ArrowRight' ? (tab === 'recent' ? 'contacts' : 'recent') : event.key === 'Home' ? 'recent' : event.key === 'End' ? 'contacts' : null;
    if (next === null) return;
    event.preventDefault(); switchTab(next); (next === 'recent' ? tabRecent : tabContacts).focus();
  });
  filter.addEventListener('input', () => { if (filter.value === query) return; query = filter.value; render(); }); // an unchanged query rebuilds nothing
  list.addEventListener('click', (event) => {
    let row = event.target;
    while (row && row !== list && row.dataset?.ref === undefined) row = row.parentNode;
    if (!row || row === list || event.isTrusted !== true || busy) return;
    const p = byRef(row.dataset.ref);
    if (!p || p.member) return; // an existing member's row is inert
    if (selected.has(p.ref)) selected.delete(p.ref); else selected.add(p.ref);
    row.setAttribute('aria-checked', String(selected.has(p.ref)));
    paint();
  });
  chips.addEventListener('click', (event) => {
    let node = event.target;
    while (node && node !== chips && !(node.className === 'group-add-remove')) node = node.parentNode;
    if (!node || node === chips || event.isTrusted !== true || busy) return;
    selected.delete(node.dataset.ref); render(); paint();
    (Array.from(chips.children).length > 0 ? chips.children[0].children[2] : filter).focus();
  });
  const cancelled = () => { shut(true); dialog.dataset.answer = 'cancelled'; };
  cancel.addEventListener('click', cancelled);
  closer.addEventListener('click', cancelled);
  back.addEventListener('click', cancelled);
  more.addEventListener('click', (event) => { if (event.isTrusted === true && dialogRef !== '' && dialog.dataset.state === 'done') void open(dialogRef); });
  /** The dialog's focusable controls in document order (visible, enabled), for the Tab trap. */
  const focusables = () => {
    const out = [];
    const walk = (node) => {
      for (const c of Array.from(node.children)) {
        if (c.hidden) continue;
        if ((c.tagName === 'BUTTON' || c.tagName === 'INPUT') && !c.disabled && c.getAttribute('tabindex') !== '-1') out.push(c);
        walk(c);
      }
    };
    walk(dialog);
    return out;
  };
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); cancelled(); return; }
    if (event.key !== 'Tab') return;
    const items = focusables();
    if (items.length === 0) { event.preventDefault(); return; }
    const at = items.indexOf(document.activeElement), next = event.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at < 0 || at === items.length - 1 ? 0 : at + 1);
    event.preventDefault(); items[next].focus();
  });
  confirm.addEventListener('click', async (event) => {
    if (dialog.dataset.state !== 'open' || busy) return;
    if (event.isTrusted !== true) { shut(true); return; } // only a trusted Confirm adds
    if (selected.size === 0 || dialogRef === '') return;
    const gen = generation, to = dialogRef, refs = [...selected], names = refs.map((r) => first(byRef(r)?.name ?? ''));
    busy = true; dialog.setAttribute('aria-busy', 'true'); paint(); show('');
    const answer = await bridge.invoke('groups.addMembers', { ref: to, refs: refs.join(' ') }).catch(() => null);
    const state = answer && typeof answer.state === 'string' ? answer.state : 'failed';
    if (gen !== generation) { say(state === 'added' ? `${names.length === 1 ? '1 person added' : `${names.length} people added`}` : told[state] ?? told.failed); return; }
    busy = false; dialog.removeAttribute('aria-busy');
    dialog.dataset.answer = state;
    if (state === 'added') {
      const title = refs.length === 1 ? '1 person added' : `${refs.length} people added`;
      doneTitle.textContent = title; doneCopy.textContent = `The group now shows "${String(answer.notice)}".`;
      picking.hidden = true; done.hidden = false; dialog.dataset.state = 'done'; selected.clear(); paint(); say(title);
      rows.dispatchEvent(new CustomEvent('msgr:chats-refresh'));
      more.focus();
      return;
    }
    const text = told[state] ?? told.failed;
    show(text); say(text); paint();
    if (state === 'stale' && (await load())) show(text); // the people are read again; their reload clears the note, so say it once more
  });
})();
