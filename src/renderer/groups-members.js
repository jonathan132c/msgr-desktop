'use strict';
// Group members (MSGR-15.4-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global. Its only
// authority is window.msgr.invoke over groups.members / groups.setRole / groups.remove / groups.setPermission / groups.leave; a
// group chat crosses as its opaque row ref, a member only as the opaque per-launch memberRef groups.members handed out, and the
// main process re-derives everything (a forged change by a non-admin answers forbidden there). Text is written with textContent.
//   - #group-members in #group-info for the selected GROUP chat (#chat-rows): the roster rows (name, role), the four permission
//     rows (the Desktop.dc.html details card's "Who can send" / "All members") and Leave group, re-read on a switch, after each
//     answer and every refreshMs while the page is visible (nothing asked while document.hidden; a rejected read keeps what is
//     shown); the rows are re-read only when groups.members' opaque stamp moved. Make admin / Remove as admin / Remove and the
//     permission buttons show only while `manage` (this account is an admin) and act only on a trusted click, ONE call at a
//     time (#group-members aria-busy while one is in flight).
//   - Leave group opens the modal #group-leave-confirm on a trusted click (focus on Cancel, Tab kept inside); Cancel, Escape and
//     an untrusted Leave send nothing and return focus to Leave group; only a trusted Leave sends ONE groups.leave.
// Every answer is said once in #group-live (page level, groups.js's region) and a failure is also SHOWN in the non-live
// #group-members-note (data-warn) until the next answer or chat switch. Signals: #group-members data-state (ready | none) /
// data-manage / data-loads / data-answer; #group-leave-confirm data-state (open | closed).
(() => {
  const by = (id) => document.getElementById(id);
  const bridge = window.msgr, live = by('group-live'), region = by('group-members'), list = by('group-members-list'), rules = by('group-rules');
  const memberNote = by('group-members-note'), leave = by('group-leave'), dialog = by('group-leave-confirm'), cancel = by('group-leave-cancel');
  const ok = by('group-leave-ok'), rows = by('chat-rows');
  if (!bridge || !live || !region || !list || !rules || !memberNote || !leave || !dialog || !cancel || !ok || !rows) return;
  const say = (text) => { live.textContent = ''; live.textContent = text; };
  const note = (text) => {
    memberNote.textContent = text; memberNote.hidden = text === '';
    if (text === '') delete memberNote.dataset.warn; else memberNote.dataset.warn = 'true';
  };
  const told = Object.freeze({
    saved: 'Done. Everyone in the group sees the change.', unchanged: 'Nothing to change.', forbidden: 'Only admins can do that.',
    stale: 'Someone changed this group first. The latest members are shown; try again.',
    invalid: 'That change can’t be made. A group with members needs at least one admin.',
    offline: 'Can’t reach the server. Nothing was changed. Try again.', unavailable: 'Groups aren’t available right now.',
    failed: 'Could not complete that. Try again.', left: 'You left the group.',
    admins: 'Make someone else an admin before you leave. A group with members needs at least one admin.' });
  const succeeded = new Set(['saved', 'unchanged', 'left']);
  const roles = Object.freeze({ admin: 'Admin', member: 'Member', pending: 'Waiting for approval' });
  const levels = Object.freeze({ members: 'All members', admins: 'Only admins' });
  const permissionOrder = ['addMembers', 'sendMessages', 'editInfo', 'pinMessages'], refreshMs = 3000;
  let ref = '', stamp = '', busy = false, timerId = null, loads = 0, manage = false, shown = {};

  const clear = () => { region.hidden = true; region.dataset.state = 'none'; list.textContent = ''; stamp = ''; manage = false; shown = {}; };
  const hasClass = (node, name) => String(node?.className ?? '').split(' ').includes(name);
  const child = (node, name) => Array.from(node.children).find((c) => hasClass(c, name)) ?? null;
  /** The nearest ancestor-or-self of `node` carrying class `name`, below `stop`. */
  const up = (node, name, stop) => { for (let at = node; at && at !== stop; at = at.parentNode) if (hasClass(at, name)) return at; return null; };
  const selectedRow = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true') ?? null;
  const applyRules = (value) => {
    const words = String(value).split(' ');
    shown = Object.fromEntries(permissionOrder.map((k, i) => [k, words[i]]));
    for (const row of Array.from(rules.children)) {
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
    list.textContent = '';
    for (const a of answers) {
      const li = document.createElement('li');
      li.className = 'group-member'; li.dataset.ref = a.memberRef; li.dataset.role = a.role;
      if (a.mine) li.dataset.mine = 'true';
      const name = document.createElement('span'); name.className = 'group-member-name'; name.textContent = a.name;
      const role = document.createElement('span'); role.className = 'details-value group-member-role'; role.textContent = roles[a.role] ?? '';
      li.appendChild(name); li.appendChild(role);
      if (manage && !a.mine) {
        if (a.role === 'admin') li.appendChild(button('member', 'Remove as admin', `Remove ${a.name} as admin`));
        else if (a.role === 'member') li.appendChild(button('admin', 'Make admin', `Make ${a.name} an admin`));
        li.appendChild(button('remove', 'Remove', `Remove ${a.name} from the group`));
      }
      list.appendChild(li);
    }
  };
  const load = async () => {
    const to = ref;
    if (to === '') return;
    const first = await bridge.invoke('groups.members', { ref: to, index: 0 }).catch(() => null);
    if (to !== ref) return;
    if (first && first.found !== true) clear();
    else if (first) {
      const wasManage = manage;
      manage = first.manage === true; region.dataset.manage = String(manage);
      applyRules(first.levels);
      region.hidden = false; region.dataset.state = 'ready';
      if (first.stamp !== stamp || wasManage !== manage) {
        const total = Math.min(first.count, 1000);
        const rest = await Promise.all(Array.from({ length: total - 1 }, (_, i) => bridge.invoke('groups.members', { ref: to, index: i + 1 }).catch(() => null)));
        if (to !== ref) return;
        // A rejected row keeps what is shown and is asked again next time; only a complete answer is drawn.
        if (rest.every((r) => r && r.found === true)) { render([first, ...rest]); stamp = first.stamp; }
      }
    }
    region.dataset.loads = String(++loads);
  };
  const schedule = () => {
    if (timerId !== null) clearTimeout(timerId);
    timerId = ref === '' ? null : setTimeout(() => {
      timerId = null;
      follow();
      if (!document.hidden) void load().then(schedule); else schedule();
    }, refreshMs);
  };
  const follow = () => {
    const row = selectedRow();
    const next = row && row.dataset.kind === 'group' ? row.dataset.ref ?? '' : '';
    if (next === ref) return;
    ref = next; clear(); note('');
    if (ref !== '') void load().then(schedule); else schedule();
  };
  /** ONE call at a time; the answer said once and, when it failed, shown; then the rows are re-read. */
  const run = async (channel, payload) => {
    if (busy || ref === '') return;
    busy = true; region.setAttribute('aria-busy', 'true');
    const r = await bridge.invoke(channel, payload).catch(() => null);
    busy = false; region.removeAttribute('aria-busy');
    const state = r && Object.hasOwn(told, r.state) ? r.state : 'failed';
    say(told[state]); note(succeeded.has(state) ? '' : told[state]); region.dataset.answer = state;
    stamp = '';
    await load();
    return state;
  };
  list.addEventListener('click', (event) => {
    const b = up(event.target, 'group-member-action', list), li = up(b, 'group-member', list);
    if (!b || !li || event.isTrusted !== true) return;
    if (b.dataset.action === 'remove') void run('groups.remove', { ref, memberRef: li.dataset.ref });
    else void run('groups.setRole', { ref, memberRef: li.dataset.ref, role: b.dataset.action });
  });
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
    if (event.isTrusted !== true || ref === '' || busy) return; // a script-made click opens nothing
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
  rows.addEventListener('click', () => follow());
  rows.addEventListener('keydown', () => follow());
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ref !== '') void load(); });
  follow();
})();
