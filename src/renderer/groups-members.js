'use strict';
// Group members (MSGR-15.4-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global. Its only
// authority is window.msgr.invoke over groups.members / groups.setRole / groups.remove / groups.setPermission / groups.leave; a
// group chat crosses as its opaque row ref, a member only as the opaque per-launch memberRef groups.members handed out, and the
// main process re-derives everything (a forged change by a non-admin answers forbidden there). Text is written with textContent.
//   - #group-members in #group-info for the selected GROUP chat (#chat-rows): the roster rows (name, role), the four permission
//     rows (the Desktop.dc.html details card's "Who can send" / "All members") and Leave group, re-read on a switch, after each
//     answer and every refreshMs while the page is visible (nothing asked while document.hidden; a rejected read keeps what is
//     shown); ONE groups.members call per read, sent with the shown stamp, so the whole roster comes back (and is redrawn)
//     only when it moved. Until the first answer the region says it is loading (data-state loading, list aria-busy); a first
//     read that fails is shown (data-state failed, a warn note) and asked again on the next poll. MSGR-11.235-DESKTOP: the
//     Permissions title, its card and Leave group are offered only in data-state ready (hidden while loading or failed, never a
//     blank card), and a chat switch the poll notices (the selection moved with no click on #chat-rows) reads the new roster once.
//     Make admin / Remove as admin / Remove and the permission buttons show only while `manage` (this account is an admin), name
//     themselves with their visible text first ("Make admin: <name>", WCAG 2.5.3) and act only on a trusted click, ONE call at a
//     time (#group-members aria-busy while one is in flight); after a member action redrew the list, focus returns to that
//     member's first button, else to Leave group.
//   - Leave group opens the modal #group-leave-confirm on a trusted click while the roster is ready (focus on Cancel, Tab kept
//     inside); Cancel, Escape and an untrusted Leave send nothing and return focus to Leave group; only a trusted Leave sends ONE
//     groups.leave.
//   - MSGR-33.5-DESKTOP: Disband group (below Leave group) is shown only while the roster is ready AND `manage` (this account is an
//     admin); it opens the modal #group-disband-confirm on a trusted click ("Disband <group name>?" from the selected chat row's
//     title, written with textContent; the warning copy; focus on Cancel, Tab kept inside). Cancel, Escape and an untrusted Disband
//     send nothing and return focus to Disband group; only a trusted Disband sends ONE groups.disband, whose answer (the ticket's
//     copy: a 403 "Only admins can disband this group", a network failure "Couldn't disband the group. Try again.") is said and shown
//     like the others'. After disbanded / gone the re-read finds nothing (the main process wiped the group), so the region clears
//     and ui.js closes the chat when its row leaves; otherwise the roster stays exactly as shown and focus returns to Disband group.
//   - MSGR-15.5-DESKTOP: a `pending` row (a link joiner waiting for an admin) shows "Approve: <name>" / "Refuse: <name>" only while
//     `manage`, on a trusted click and ONE call at a time like the other row actions (groups.approve / groups.refuse; the main
//     process re-checks the role against the stored roster). The invite link row / panel and Join with link are group-invite.js's.
//   - MSGR-15.6-DESKTOP: Add members (#group-add, in the roster's header) is shown only while the roster is ready AND groups.members says
//     `add` (data-add on #group-members); every read (and a clear) also dispatches `msgr:group-members` {ref, add} on #group-members, so
//     groups-add.js closes an open dialog the moment this account may no longer add. The dialog itself is groups-add.js.
//   - MSGR-13.9-DESKTOP: a member row that has actions also opens the script-built #member-menu (right-click, or Shift+F10 / ContextMenu on
//     one of its buttons) listing the same actions; a trusted item click makes the same ONE call as the button. No artboard: named gap.
// Every answer is said once in #group-live (page level, groups.js's region) and a failure is also SHOWN in the non-live
// #group-members-note (data-warn) until the next answer or chat switch. Signals: #group-members data-state (loading | ready | failed | none) /
// data-manage / data-loads / data-answer; #group-leave-confirm and #group-disband-confirm data-state (open | closed).
(() => {
  const by = (id) => document.getElementById(id);
  const bridge = window.msgr, live = by('group-live'), region = by('group-members'), list = by('group-members-list'), rules = by('group-rules');
  const memberNote = by('group-members-note'), leave = by('group-leave'), dialog = by('group-leave-confirm'), cancel = by('group-leave-cancel');
  const ok = by('group-leave-ok'), rows = by('chat-rows'), rulesTitle = by('group-rules-title');
  const disband = by('group-disband'), disbandDialog = by('group-disband-confirm'), disbandTitle = by('group-disband-title');
  const disbandCancel = by('group-disband-cancel'), disbandOk = by('group-disband-ok'), addButton = by('group-add');
  if (!bridge || !live || !region || !list || !rules || !rulesTitle || !memberNote || !leave || !dialog || !cancel || !ok || !rows
    || !disband || !disbandDialog || !disbandTitle || !disbandCancel || !disbandOk || !addButton) return;
  const say = (text) => { live.textContent = ''; live.textContent = text; };
  const note = (text, warn = text !== '') => {
    memberNote.textContent = text; memberNote.hidden = text === '';
    if (warn) memberNote.dataset.warn = 'true'; else delete memberNote.dataset.warn;
  };
  const told = Object.freeze({
    saved: 'Done. Everyone in the group sees the change.', unchanged: 'Nothing to change.', forbidden: 'Only admins can do that.',
    stale: 'Someone changed this group first. The latest members are shown; try again.',
    invalid: 'That change can’t be made. A group with members needs at least one admin.',
    offline: 'Can’t reach the server. Nothing was changed. Try again.', unavailable: 'Groups aren’t available right now.',
    failed: 'Could not complete that. Try again.', left: 'You left the group.',
    loading: 'Loading members…', loadFailed: 'Couldn’t load the members. Trying again…',
    admins: 'Make someone else an admin before you leave. A group with members needs at least one admin.' });
  const succeeded = new Set(['saved', 'unchanged', 'left']);
  // MSGR-15.5-DESKTOP: Approve / Refuse's answers (renderer copy; named gap: no approve / refuse artboard); the other words are `told`'s.
  const toldJoin = Object.freeze({ ...told, saved: 'Done.', unchanged: 'That person was already handled.', invalid: 'That person can’t be changed.',
    stale: 'Someone changed this group first. The latest members are shown; try again.' });
  // MSGR-33.5-DESKTOP: groups.disband's words, the ticket's strings byte for byte (ASCII apostrophes); success copy and `gone` are renderer copy (named gap: no artboard).
  const toldDisband = Object.freeze({
    disbanded: 'You disbanded the group.', forbidden: 'Only admins can disband this group', offline: "Couldn't disband the group. Try again.",
    failed: "Couldn't disband the group. Try again.", gone: 'This group no longer exists.', unavailable: told.unavailable });
  const disbandDone = new Set(['disbanded', 'gone']);
  const roles = Object.freeze({ admin: 'Admin', member: 'Member', pending: 'Waiting for approval' });
  const levels = Object.freeze({ members: 'All members', admins: 'Only admins' });
  const permissionOrder = ['addMembers', 'sendMessages', 'editInfo', 'pinMessages'], refreshMs = 3000;
  let ref = '', stamp = '', busy = false, timerId = null, loads = 0, manage = false, shown = {}, add = false;
  let disbandRef = '';

  /**
   * The ONE writer of data-state. MSGR-11.235-DESKTOP nit 5: the Permissions title, its card and Leave group are offered only once the
   * roster is ready (the shipped `.workspace [hidden]` rule takes them out of layout), so loading or failed never shows a blank card.
   * MSGR-33.5-DESKTOP: Disband group needs a ready roster AND `manage`, so a member (or a roster not read yet) never sees it.
   * MSGR-15.6-DESKTOP: Add members needs a ready roster AND `add` (groups.members' answer, the stored roster's addMembers rule).
   */
  const setState = (s) => {
    region.dataset.state = s;
    const ready = s === 'ready';
    rulesTitle.hidden = !ready; rules.hidden = !ready; leave.hidden = !ready; disband.hidden = !(ready && manage);
    addButton.hidden = !(ready && add); region.dataset.add = String(ready && add);
  };
  /** Tells groups-add.js (the open Add members dialog) what this read now says: the group and whether this account may still add. */
  const announce = () => region.dispatchEvent(new CustomEvent('msgr:group-members', { detail: { ref, add } }));
  const clear = () => { closeMenu(false); region.hidden = true; add = false; setState('none'); list.textContent = ''; stamp = ''; manage = false; shown = {}; announce(); };
  const hasClass = (node, name) => String(node?.className ?? '').split(' ').includes(name);
  const child = (node, name) => Array.from(node.children).find((c) => hasClass(c, name)) ?? null;
  /** The nearest ancestor-or-self of `node` carrying class `name`, below `stop`. */
  const up = (node, name, stop) => { for (let at = node; at && at !== stop; at = at.parentNode) if (hasClass(at, name)) return at; return null; };
  const selectedRow = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true') ?? null;
  const applyRules = (value) => {
    const words = String(value).split(' ');
    shown = Object.fromEntries(permissionOrder.map((k, i) => [k, words[i]]));
    for (const row of Array.from(rules.children)) {
      if (!row.dataset.permission) continue; // MSGR-15.5-DESKTOP: the Invite link row is group-invite.js's
      const level = shown[row.dataset.permission], text = levels[level] ?? '', label = row.children[0]?.textContent ?? '';
      const value = child(row, 'details-value'), change = child(row, 'group-rule-change');
      if (value) { value.textContent = text; value.hidden = manage; }
      if (change) {
        change.textContent = text; change.hidden = !manage;
        change.setAttribute('aria-label', `${label}: ${text}. Change to ${level === 'members' ? 'only admins' : 'all members'}`);
      }
    }
  };
  const button = (action, text, label) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'devices-button group-member-action'; b.dataset.action = action; b.textContent = text; b.setAttribute('aria-label', label);
    return b;
  };
  const render = (answers) => {
    closeMenu(false); // MSGR-13.9-DESKTOP: a redrawn roster closes the member menu
    list.textContent = '';
    for (const a of answers) {
      const li = document.createElement('li');
      li.className = 'group-member'; li.dataset.ref = a.memberRef; li.dataset.role = a.role;
      if (a.mine) li.dataset.mine = 'true';
      const name = document.createElement('span'); name.className = 'group-member-name'; name.textContent = a.name;
      const role = document.createElement('span'); role.className = 'details-value group-member-role'; role.textContent = roles[a.role] ?? '';
      li.appendChild(name); li.appendChild(role);
      if (manage && !a.mine) {
        // MSGR-11.235-DESKTOP nit 4 (WCAG 2.5.3 Label in Name): the visible text leads the accessible name, the member follows.
        if (a.role === 'pending') {
          // MSGR-15.5-DESKTOP: a link joiner waiting for approval is approved or refused (never made admin or "removed"); label-in-name as above.
          li.appendChild(button('approve', 'Approve', `Approve: ${a.name}`));
          li.appendChild(button('refuse', 'Refuse', `Refuse: ${a.name}`));
        } else {
          if (a.role === 'admin') li.appendChild(button('member', 'Remove as admin', `Remove as admin: ${a.name}`));
          else if (a.role === 'member') li.appendChild(button('admin', 'Make admin', `Make admin: ${a.name}`));
          li.appendChild(button('remove', 'Remove', `Remove ${a.name} from the group`));
        }
      }
      list.appendChild(li);
    }
  };
  /** ONE groups.members read: the whole roster when its stamp moved (rows [] while the stamp asked is current). */
  const load = async () => {
    const to = ref;
    if (to === '') return;
    const answer = await bridge.invoke('groups.members', { ref: to, stamp }).catch(() => null);
    if (to !== ref) return;
    if (answer && answer.found !== true) clear();
    else if (answer) {
      manage = answer.manage === true; region.dataset.manage = String(manage); add = answer.add === true;
      applyRules(answer.levels);
      if (answer.rows.length > 0) { render(answer.rows); stamp = answer.stamp; }
      if (region.dataset.state !== 'ready') note('');
      region.hidden = false; setState('ready'); list.removeAttribute('aria-busy'); announce();
    } else if (stamp === '') {
      // Nothing shown yet and the read failed: say so (and try again on the next poll); a shown roster is kept as it is.
      region.hidden = false; setState('failed'); list.removeAttribute('aria-busy'); note(told.loadFailed);
    }
    region.dataset.loads = String(++loads);
  };
  const schedule = () => {
    if (timerId !== null) clearTimeout(timerId);
    timerId = ref === '' ? null : setTimeout(() => {
      timerId = null;
      // MSGR-11.235-DESKTOP nit 3: a switch this poll just noticed has already started the new chat's read (follow) and re-armed the
      // timer, so a second read here would ask for the same roster twice.
      if (follow()) return;
      if (!document.hidden) void load().then(schedule); else schedule();
    }, refreshMs);
  };
  /** Follows the selected row; true when it moved to another chat (that chat's read is then already on its way, or there is none). */
  const follow = () => {
    const row = selectedRow();
    const next = row && row.dataset.kind === 'group' ? row.dataset.ref ?? '' : '';
    if (next === ref) return false;
    if (disbandRef !== '') closeDisband(false);
    ref = next; clear(); note('');
    if (ref === '') { schedule(); return true; }
    region.hidden = false; setState('loading'); list.setAttribute('aria-busy', 'true'); note(told.loading, false);
    void load().then(schedule);
    return true;
  };
  /** ONE call at a time; the answer said once and, when it failed, shown; then the roster is re-read (redrawn only if its stamp moved). */
  const run = async (channel, payload, copy = told, success = succeeded) => {
    if (busy || ref === '') return;
    busy = true; region.setAttribute('aria-busy', 'true');
    const r = await bridge.invoke(channel, payload).catch(() => null);
    busy = false; region.removeAttribute('aria-busy');
    const state = r && Object.hasOwn(copy, r.state) ? r.state : 'failed';
    say(copy[state]); note(success.has(state) ? '' : copy[state]); region.dataset.answer = state;
    await load();
    return state;
  };
  /** After a member action redrew the list, focus goes back to that member's first button, else (gone, or no button) Leave group. */
  const refocus = (li, memberRef) => {
    if (Array.from(list.children).includes(li) || ref === '') return; // not redrawn: focus is where the user left it
    const again = Array.from(list.children).find((c) => c.dataset.ref === memberRef);
    const target = again ? Array.from(again.children).find((c) => hasClass(c, 'group-member-action')) : null;
    (target ?? leave).focus();
  };
  /** One member action (a row button's or the member menu's item): the same ONE call, then the focus rule above. */
  const act = async (li, action) => {
    const memberRef = li.dataset.ref;
    if (action === 'remove') await run('groups.remove', { ref, memberRef });
    else if (action === 'approve' || action === 'refuse') await run(`groups.${action}`, { ref, memberRef }, toldJoin);
    else await run('groups.setRole', { ref, memberRef, role: action });
    refocus(li, memberRef);
  };
  list.addEventListener('click', async (event) => {
    const b = up(event.target, 'group-member-action', list), li = up(b, 'group-member', list);
    if (!b || !li || event.isTrusted !== true || busy) return;
    await act(li, b.dataset.action);
  });
  // MSGR-13.9-DESKTOP: the member menu (#member-menu, built here so index.html gains no markup): a right-click on a member row that
  // has actions, or Shift+F10 / ContextMenu on one of its action buttons, lists the row's own action buttons as menu items (the same
  // labels). Arrow / Home / End move, Escape closes and returns focus to the action button that opened the menu by keyboard, else (a
  // right-click) the row's first action (MSGR-11.290-DESKTOP nit 2), Tab and an outside click close; only a TRUSTED item click runs
  // act(). A row with no actions (this account is no admin, or it is your own row) opens nothing (named gap).
  const menu = document.createElement('div');
  menu.setAttribute('id', 'member-menu'); menu.className = 'folder-menu member-menu'; menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', 'Member'); menu.hidden = true;
  region.appendChild(menu);
  let menuLi = null, opener = null; // MSGR-11.290-DESKTOP nit 2: opener = the action button a keyboard open came from (null for a right-click)
  const actionsOf = (li) => Array.from(li.children).filter((c) => hasClass(c, 'group-member-action'));
  const closeMenu = (restore) => {
    const li = menuLi, back = opener;
    menuLi = null; opener = null; menu.hidden = true; menu.textContent = '';
    if (restore && li) (actionsOf(li).includes(back) ? back : actionsOf(li)[0])?.focus();
  };
  const openMenu = (li, x, y, from = null) => {
    const actions = actionsOf(li);
    if (actions.length === 0 || busy) return;
    menu.textContent = '';
    for (const a of actions) {
      const item = document.createElement('button');
      item.type = 'button'; item.className = 'folder-menu-item'; item.tabIndex = -1; item.setAttribute('role', 'menuitem');
      item.dataset.action = a.dataset.action; item.textContent = a.textContent; item.setAttribute('aria-label', a.getAttribute('aria-label') ?? a.textContent);
      menu.appendChild(item);
    }
    menuLi = li; opener = from; menu.hidden = false;
    const room = (at, size, extent) => (Number(extent) > 0 ? Math.max(0, Math.min(at, Number(extent) - size)) : at);
    if (menu.style) { menu.style.left = `${room(x, Number(menu.offsetWidth) || 0, window.innerWidth)}px`; menu.style.top = `${room(y, Number(menu.offsetHeight) || 0, window.innerHeight)}px`; }
    menu.children[0].focus();
  };
  list.addEventListener('contextmenu', (event) => {
    const li = up(event.target, 'group-member', list);
    if (!li || actionsOf(li).length === 0) return;
    event.preventDefault(); openMenu(li, Number(event.clientX) || 0, Number(event.clientY) || 0);
  });
  list.addEventListener('keydown', (event) => {
    if (event.isTrusted !== true || !(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey === true))) return;
    const b = up(event.target, 'group-member-action', list), li = up(b, 'group-member', list);
    if (!b || !li) return;
    const box = typeof li.getBoundingClientRect === 'function' ? li.getBoundingClientRect() : { left: 0, bottom: 0 };
    event.preventDefault(); openMenu(li, Number(box.left) || 0, Number(box.bottom) || 0, b);
  });
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); closeMenu(true); return; }
    if (event.key === 'Tab') { closeMenu(false); return; }
    const items = Array.from(menu.children), i = items.indexOf(event.target);
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || items.length === 0) return;
    event.preventDefault();
    items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (Math.max(i, 0) + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
  });
  menu.addEventListener('click', (event) => {
    const item = up(event.target, 'folder-menu-item', menu), li = menuLi;
    if (!item || event.isTrusted !== true || li === null) return;
    const action = item.dataset.action, listed = Array.from(list.children).includes(li);
    closeMenu(false);
    if (listed && !busy) void act(li, action);
  });
  document.addEventListener('click', (event) => { if (menuLi !== null && !menu.contains(event.target)) closeMenu(false); });
  rules.addEventListener('click', (event) => {
    const b = up(event.target, 'group-rule-change', rules), row = up(b, 'group-rule', rules);
    if (!b || !row || event.isTrusted !== true) return;
    const permission = row.dataset.permission;
    void run('groups.setPermission', { ref, permission, level: shown[permission] === 'members' ? 'admins' : 'members' });
  });

  // Leave group and its confirm.
  const close = (restore) => {
    dialog.hidden = true; dialog.dataset.state = 'closed';
    if (restore) leave.focus();
  };
  leave.addEventListener('click', (event) => {
    // A script-made click opens nothing; neither does one while the roster is not ready (the button is hidden then: MSGR-11.235-DESKTOP nit 5).
    if (event.isTrusted !== true || ref === '' || busy || region.dataset.state !== 'ready') return;
    dialog.hidden = false; dialog.dataset.state = 'open';
    cancel.focus();
  });
  cancel.addEventListener('click', () => close(true));
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); close(true); return; }
    if (event.key === 'Tab') { event.preventDefault(); (document.activeElement === cancel ? ok : cancel).focus(); }
  });
  ok.addEventListener('click', async (event) => {
    if (event.isTrusted !== true) { close(true); return; } // only a trusted Leave leaves
    close(false);
    const state = await run('groups.leave', { ref });
    if (state === 'left') selectedRow()?.focus(); else leave.focus();
  });

  // MSGR-33.5-DESKTOP: Disband group and its confirm (the same modal rules as Leave group's).
  const closeDisband = (restore) => {
    disbandRef = '';
    disbandDialog.hidden = true; disbandDialog.dataset.state = 'closed';
    if (restore) disband.focus();
  };
  disband.addEventListener('click', (event) => {
    // A script-made click opens nothing; neither does one while the roster is not ready or this account does not manage it (the button is hidden then).
    if (event.isTrusted !== true || ref === '' || busy || region.dataset.state !== 'ready' || !manage) return;
    const row = selectedRow();
    if (row?.dataset.ref !== ref) return;
    disbandRef = ref;
    disbandTitle.textContent = `Disband ${row.dataset.title || 'Unknown'}?`;
    disbandDialog.hidden = false; disbandDialog.dataset.state = 'open';
    disbandCancel.focus();
  });
  disbandCancel.addEventListener('click', () => closeDisband(true));
  disbandDialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); closeDisband(true); return; }
    if (event.key === 'Tab') { event.preventDefault(); (document.activeElement === disbandCancel ? disbandOk : disbandCancel).focus(); }
  });
  disbandOk.addEventListener('click', async (event) => {
    if (event.isTrusted !== true) { closeDisband(true); return; } // only a trusted Disband disbands
    const target = disbandRef;
    closeDisband(false);
    if (target === '' || selectedRow()?.dataset.ref !== target || ref !== target) return;
    const state = await run('groups.disband', { ref: target }, toldDisband, disbandDone);
    if (state !== undefined && disbandDone.has(state)) {
      selectedRow()?.focus();
      rows.dispatchEvent(new CustomEvent('msgr:chats-refresh'));
    } else disband.focus();
  });
  rows.addEventListener('click', () => follow());
  rows.addEventListener('keydown', () => follow());
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ref !== '') void load(); });
  follow();
})();
