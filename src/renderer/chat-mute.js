'use strict';
// Chat notification mute and mentions-only (MSGR-16.7-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no
// global. Its ONLY authority is window.msgr.invoke over chats.mute / chats.setMute, naming a chat only by an opaque row ref (the selected
// #chat-rows row, or the ref the chat row menu was opened on, #row-menu data-ref); the main process re-derives the ref against the rows
// listed now and owns every word shown: the row's value ("All messages", "Mentions only", "Muted", "Muted until <time>"), the row menu's
// item, the preset labels and the announcements. No time, duration or copy table lives here.
//   - Group details' Notifications row (#chat-notify-row, Desktop.dc.html's first row of the card): shown for the selected GROUP chat once
//     chats.mute answered found + settable; its value is the answer's. A TRUSTED click opens #mute-menu under it.
//   - The chat row menu's #row-menu-notify (folders.js opens the menu and writes #row-menu data-ref and data-state): labelled from ONE
//     chats.mute for that ref, hidden unless found + settable. A TRUSTED click on "Mute notifications…" opens #mute-menu under the row; on
//     "Unmute notifications" (the chat is muted now) it sends ONE chats.setMute off. It is distinct from #row-menu-mute (this window's
//     sound mute, MSGR-20.3-DESKTOP), which stays.
//   - #mute-menu (role=menu, the timer menu's vocabulary): one menuitemradio per preset main names (the current off / always one checked
//     and focused; a timed mute checks none: the renderer never knows a time) and, only where `mentionsAllowed` (a group), a "Mentions only"
//     menuitemcheckbox. ArrowUp / ArrowDown / Home / End move, Escape closes and returns focus to the opener, Tab closes. Only a TRUSTED
//     choice sends ONE chats.setMute (a preset choice keeps mentionsOnly; the checkbox sends `keep` with the flipped flag, so a running
//     timed mute is not restarted); Escape, a click outside and a script-made click send nothing. #mute-live says main's announcement once.
//   - It re-reads on a chat switch, on becoming visible, after each answer and every pollMs while visible and a GROUP is selected (a timed mute's end and another
//     computer's change show without a timer of main's); a failure leans toward `unavailable`: the row stays hidden, nothing is invented.
// Text is written with textContent only. Signals: #mute-menu data-sends (requests sent), #chat-notify-row data-state.
(() => {
  const by = (id) => document.getElementById(id);
  const rows = by('chat-rows'), rowMenu = by('row-menu'), item = by('row-menu-notify'), notifyRow = by('chat-notify-row'), notifyValue = by('chat-notify-value');
  const menu = by('mute-menu'), live = by('mute-live');
  if (!rows || !menu || !live) return;
  const bridge = window.msgr;
  if (!bridge) return;
  const pollMs = 3000;
  const selectedRow = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true') ?? null;
  const selectedRef = () => selectedRow()?.dataset.ref ?? '';
  const rowOf = (ref) => Array.from(rows.children).find((r) => r.dataset.ref === ref) ?? null;
  const write = (node, value) => { if (node && node.textContent !== value) node.textContent = value; };
  const fit = (at, size, room) => { const r = Number(room); return Number.isFinite(r) && r > 0 ? Math.max(0, Math.min(at, r - size)) : at; };
  const isRef = (v) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
  let opening = false, shown = null, shownRef = '', asks = 0, timer = null, sends = 0, opener = null, menuRef = '', menuAnswer = null, itemRef = '', itemAnswer = null;

  /** A usable answer: found, a closed shape, and the presets list lining up with their labels. */
  const usable = (a) => a !== null && typeof a === 'object' && a.found === true && typeof a.value === 'string' && typeof a.presets === 'string' && typeof a.presetLabels === 'string'
    && a.presets !== '' && a.presets.split(' ').length === a.presetLabels.split('\n').length;
  const ask = (ref) => (isRef(ref) ? bridge.invoke('chats.mute', { ref }).catch(() => null) : Promise.resolve(null));

  const paintRow = (answer, ref) => {
    if (!notifyRow || !notifyValue) return;
    const ok = usable(answer) && answer.kind === 'group' && answer.settable === true;
    notifyRow.hidden = !ok;
    notifyRow.dataset.state = ok ? 'ready' : 'unavailable';
    if (ok) { write(notifyValue, answer.value); notifyRow.setAttribute('aria-label', `Notifications, ${answer.value}`); notifyRow.dataset.ref = ref; } else { write(notifyValue, ''); delete notifyRow.dataset.ref; }
  };
  // Only a GROUP row has the Notifications row, so only a selected group is asked and polled (the row menu asks on its own when it opens).
  const groupSelected = () => selectedRow()?.dataset.kind === 'group';
  const arm = () => { if (timer === null && !document.hidden && groupSelected()) timer = setTimeout(() => { timer = null; void refresh(); }, pollMs); };
  const refresh = async () => {
    const ref = selectedRef(), mine = ++asks;
    const answer = ref === '' || !groupSelected() ? null : await ask(ref);
    if (mine !== asks) return;
    if (selectedRef() === ref) { shown = answer; shownRef = ref; paintRow(answer, ref); }
    arm();
  };

  const items = () => Array.from(menu.children).filter((b) => b.getAttribute('role') !== 'separator');
  const closeMenu = (focus) => {
    if (menu.hidden) return;
    menu.hidden = true; if (opener) opener.setAttribute('aria-expanded', 'false');
    if (focus && opener) opener.focus();
  };
  /** Under the opener, end-aligned to it, kept inside the window (the timer menu's placement). */
  const place = () => {
    const r = opener?.getBoundingClientRect?.();
    if (!r || !menu.style) return;
    const w = Number(menu.offsetWidth) || 0, h = Number(menu.offsetHeight) || 0;
    menu.style.left = `${fit((Number(r.right) || 0) - w, w, window.innerWidth)}px`;
    menu.style.top = `${fit(Number(r.bottom) || 0, h, window.innerHeight)}px`;
  };
  const openMenu = (from, ref, answer) => {
    if (!usable(answer) || answer.settable !== true) return;
    opener = from; menuRef = ref; menuAnswer = answer;
    // The click that opens the menu is still bubbling to the document's outside-click rule (the row menu's item is not inside the opener): that one event never closes it.
    opening = true; void Promise.resolve().then(() => { opening = false; });
    const names = answer.presets.split(' '), labels = answer.presetLabels.split('\n');
    // The current choice: off, or always. A timed mute checks none (no time is known here); the first item takes the focus.
    const current = answer.state === 'off' ? 'off' : answer.state === 'always' ? 'always' : '';
    const built = names.map((name, i) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'folder-menu-item'; b.setAttribute('role', 'menuitemradio'); b.tabIndex = -1;
      b.dataset.preset = name; b.setAttribute('aria-checked', String(name === current)); b.textContent = labels[i]; return b;
    });
    if (answer.mentionsAllowed === true) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'folder-menu-item'; b.setAttribute('role', 'menuitemcheckbox'); b.tabIndex = -1;
      b.dataset.mentions = 'toggle'; b.setAttribute('aria-checked', String(answer.mentionsOnly === true)); b.textContent = 'Mentions only'; built.push(b);
    }
    menu.replaceChildren(...built);
    menu.hidden = false; opener.setAttribute('aria-expanded', 'true'); place();
    (items().find((b) => b.getAttribute('aria-checked') === 'true' && b.dataset.preset !== undefined) ?? items()[0])?.focus();
  };

  if (notifyRow) notifyRow.addEventListener('click', (event) => {
    if (event.isTrusted !== true) return;
    if (!menu.hidden) { closeMenu(true); return; }
    // Only for the chat whose answer this script last read (the selected group chat).
    if (shown !== null && shownRef !== '' && shownRef === selectedRef() && !notifyRow.hidden) openMenu(notifyRow, shownRef, shown);
  });

  // The row menu's item: labelled from one chats.mute for the ref the menu was OPENED on; an answer for a menu opened since is dropped.
  const labelItem = async () => {
    if (!item || !rowMenu) return;
    const ref = rowMenu.dataset.ref ?? '';
    item.hidden = true; itemAnswer = null; itemRef = '';
    if (!isRef(ref)) return;
    const answer = await ask(ref);
    if ((rowMenu.dataset.ref ?? '') !== ref || rowMenu.hidden === true) return;
    if (!usable(answer) || answer.settable !== true || typeof answer.label !== 'string' || answer.label === '') return;
    itemRef = ref; itemAnswer = answer; write(item, answer.label);
    // "Unmute notifications" acts at once and opens no menu, so only "Mute notifications…" announces a submenu.
    if (answer.state === 'off') { item.setAttribute('aria-haspopup', 'menu'); item.setAttribute('aria-controls', 'mute-menu'); } else { item.removeAttribute('aria-haspopup'); item.removeAttribute('aria-controls'); }
    item.hidden = false;
  };
  if (item && rowMenu) {
    new MutationObserver(() => { if (String(rowMenu.dataset.state ?? '').startsWith('open-')) void labelItem(); else { item.hidden = true; } }).observe(rowMenu, { attributes: true, attributeFilter: ['data-state'] });
    item.addEventListener('click', (event) => {
      const ref = itemRef, answer = itemAnswer;
      if (event.isTrusted !== true || item.hidden || ref === '' || answer === null || (rowMenu.dataset.ref ?? '') !== ref) return;
      if (answer.state !== 'off') { void send(ref, 'off', answer.mentionsOnly === true, rowOf(ref)); return; } // "Unmute notifications": one click
      // The row menu closes on this click (folders.js); the preset menu opens under the row, which takes focus back on close.
      const row = rowOf(ref);
      if (row) openMenu(row, ref, answer);
    });
  }

  menu.addEventListener('keydown', (event) => {
    const list = items(), at = list.indexOf(event.target);
    const move = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[event.key];
    if (event.key === 'Escape') { event.preventDefault(); closeMenu(true); return; }
    if (event.key === 'Tab') { closeMenu(false); return; } // leave the menu: the platform moves focus on
    if (move !== undefined && list.length > 0) { event.preventDefault(); list[(move + list.length) % list.length].focus(); }
  });
  /** ONE chats.setMute; main's announcement is said once, then every surface is re-read. */
  const send = async (ref, preset, mentionsOnly, focusTo) => {
    menu.dataset.sends = String(++sends);
    const r = await bridge.invoke('chats.setMute', { ref, preset, mentionsOnly }).catch(() => null);
    write(live, r !== null && typeof r === 'object' && r.done === true && typeof r.announcement === 'string' && r.announcement !== '' ? r.announcement : 'The notification setting could not be changed');
    if (focusTo && typeof focusTo.focus === 'function' && focusTo.isConnected !== false) focusTo.focus();
    if (timer !== null) { clearTimeout(timer); timer = null; }
    void refresh();
  };
  /** The menu item (a direct child of #mute-menu) the event happened in, or null. */
  const itemOf = (node) => { for (let n = node; n && n !== menu; n = n.parentNode) if (n.parentNode === menu) return n; return null; };
  menu.addEventListener('click', (event) => {
    const target = itemOf(event.target);
    if (!event.isTrusted || target === null || (target.dataset.preset === undefined && target.dataset.mentions === undefined)) return;
    const ref = menuRef, answer = menuAnswer;
    closeMenu(true);
    if (ref === '' || answer === null) return;
    const mentions = answer.mentionsAllowed === true && answer.mentionsOnly === true;
    if (target.dataset.mentions !== undefined) void send(ref, 'keep', !mentions, null);
    else void send(ref, target.dataset.preset, mentions, null);
  });
  document.addEventListener('click', (event) => { if (!opening && !menu.hidden && !menu.contains(event.target) && !(opener && opener.contains(event.target))) closeMenu(false); });
  rows.addEventListener('click', () => { closeMenu(false); if (timer !== null) { clearTimeout(timer); timer = null; } void refresh(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && timer === null) void refresh(); });
  void refresh();
})();
