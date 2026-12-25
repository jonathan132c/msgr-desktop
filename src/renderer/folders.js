'use strict';
// Chat folders (MSGR-13.4-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority is the frozen
// window.msgr.invoke bridge over chats.folders / chats.folder (the tabs) and chats.folderCreate / folderRename /
// folderReorder / folderDelete / folderMove (the writes) and chats.folderUndo (MSGR-13.5-DESKTOP), plus the row menu's chats.pin,
// chats.delete and messages.read (MSGR-13.7-DESKTOP); a folder and a chat cross only as opaque refs, and the main
// process re-derives every ref it is sent. It renders:
//   - the tab strip above the rows (#folder-tabs, the design of record's pills, Desktop.dc.html): All first, the user folders
//     in order, Unread last; role="tab" buttons with a roving tabindex (ArrowLeft/ArrowRight/Home/End move focus, Enter/Space
//     or a click selects). The selected tab filters #chat-rows (and multichat.js's #chat-row-adds slots) by hiding the rows it
//     does not hold: All hides nothing, so every chat is always reachable there. A tab that disappears falls back to All.
//   - the folder menu (#folder-menu: Edit, Reorder, Delete), opened ONLY on a user tab by a right-click (contextmenu), a
//     press-and-hold (pointerdown held for holdMs) or Shift+F10 / the ContextMenu key on the focused tab; the fixed tabs open
//     nothing. Focus moves to its first item; ArrowUp/ArrowDown/Home/End move it, Escape (or Tab) closes it and returns focus
//     to the tab. Delete asks first (below); Edit and Reorder open Settings > Chat folders on it.
//     No key is a destructive shortcut: Delete/Backspace are never handled anywhere here, so in a text field they only edit.
//   - MSGR-13.5-DESKTOP delete: the menu's Delete and Settings' per-folder Delete open ONE confirm dialog
//     (#folder-delete-confirm, modal, naming the folder; focus on Cancel, Tab stays inside). Cancel or Escape closes it, sends
//     nothing and returns focus to where Delete was chosen; only a TRUSTED Delete click (the user's own pointer, Enter or
//     Space on the button) sends chats.folderDelete, once. Its chats stay in All; a deleted active tab falls back to All,
//     which then takes focus (from Settings, focus goes to the next folder, or to the new-folder name). A delete that landed
//     shows the Undo toast (#folder-undo) for undoMs: Undo sends chats.folderUndo (it names nothing: the main process holds
//     the folder and its own clock decides; this timer only hides the toast) and focus goes to the restored folder.
//     What happened is said in #folder-undo-live (ONE always-present polite status region whose TEXT changes).
//     MSGR-11.98-DESKTOP: opening the confirm hides a showing toast; a press inside the confirm off its buttons refocuses
//     Cancel (Escape / Tab keep working); keyboard focus or the pointer on the toast pauses its timer (undoMs again once
//     both left; the main clock still decides); while it shows, a trusted Ctrl/Cmd+Z outside a text field or modal is its
//     Undo (keyboard users need not Tab to the document's end within undoMs); a toast hidden with focus in it returns focus where the delete left it; a
//     refused delete / Undo is also SHOWN in the non-live #folder-note until the next confirm, a success or unlink.
//   - the chat-row menu (#row-menu, right-click or Shift+F10 / ContextMenu on a row): "Move to folder" lists the user folders
//     (the one holding the chat marked) and "Remove from folder"; a choice is one chats.folderMove (MSGR-11.77-DESKTOP: a refused
//     one is said in #folder-undo-live and shown in #folder-note; a refused reorder is said in #folders-status). MSGR-13.7-DESKTOP: above it,
//     the chat's own actions: Pin / Unpin (chats.pin, the label from the row's data-pinned), Mark as read (messages.read),
//     Open in new window (multichat.js's Multi toggle + "+N" button, so the multi-chat column limit decides; at the limit it
//     opens nothing) and Delete (this device only), which opens the #chat-delete-confirm dialog (focus on Cancel; Cancel /
//     Escape / a script-made click send nothing; only a TRUSTED Delete click sends chats.delete, once). Every action targets
//     the ref the menu was opened on, never a row index. Signals: #row-menu data-action-ref / data-action / data-acted, #chat-delete-confirm
//     data-state / data-answer. MSGR-15.7-DESKTOP: for a DIRECT row, Block / Unblock (#row-menu-block), shown and labelled from
//     ONE chats.blockStatus for the opened ref; the menu writes that ref on #row-menu data-ref and block.js does the rest (its
//     confirm, trusted clicks only).
//     MSGR-20.3-DESKTOP: Mute sounds until window closes / Unmute sounds is a trusted, renderer-local action (no bridge
//     call). Its per-chat refs live only in this window, survive row repaint/reorder and folder filtering, and are dropped
//     when a chat leaves the list or the computer unlinks. data-muted on each row is the production input to sounds.js;
//     the item stays hidden until sounds.js loads. This is not a persisted or phone-synced notification preference.
//   - Settings > Chat folders (#folders): the folders in order with their chat count, Edit (rename inline in #folders-rename:
//     Enter saves, Escape cancels; the field is a plain text input), drag-to-reorder (dragstart/dragover/drop) and the
//     keyboard equivalent (Move up / Move down, or Alt+ArrowUp / Alt+ArrowDown on a folder), and create (#folders-new-name +
//     Create folder, or Enter). Hidden while this computer is not linked.
// The main process does not push: chats.folders is polled once a second (one timer at a time; MSGR-11.77-DESKTOP: not while
// document.hidden, once at once on becoming visible) and the tabs are refetched in one batch only when its revision changed. A failed poll changes nothing. Text is written with textContent only. Signals:
// #folder-tabs data-state once per poll answer; #folder-menu / #row-menu data-state per open/close; #folders data-state per
// write answer; #folder-delete-confirm data-state per open/close and data-answer per Cancel / delete answer; #folder-undo
// data-state per show / expiry / undo answer.
(() => {
  const by = (id) => document.getElementById(id);
  const strip = by('folder-tabs'), menu = by('folder-menu'), rowMenu = by('row-menu'), rows = by('chat-rows'), adds = by('chat-row-adds');
  const settings = by('folders'), list = by('folders-list'), editor = by('folders-rename'), editName = by('folders-rename-name');
  const editSave = by('folders-rename-save'), editCancel = by('folders-rename-cancel'), newName = by('folders-new-name'), create = by('folders-create');
  const status = by('folders-status'), railSettings = by('rail-settings');
  const bridge = window.msgr;
  if (!bridge || !strip || !menu || !rowMenu || !rows || !settings || !list || !editor || !editName || !editSave || !editCancel || !newName || !create || !status) return;
  const holdMs = 500;
  const items = { edit: by('folder-menu-edit'), reorder: by('folder-menu-reorder'), remove: by('folder-menu-delete') };
  const rowItems = by('row-menu-items');
  if (!items.edit || !items.reorder || !items.remove || !rowItems) return;
  const confirmBox = by('folder-delete-confirm'), confirmName = by('folder-delete-name'), confirmCancel = by('folder-delete-cancel'), confirmOk = by('folder-delete-ok');
  const undoBox = by('folder-undo'), undoText = by('folder-undo-text'), undoButton = by('folder-undo-button'), undoLive = by('folder-undo-live');
  if (!confirmBox || !confirmName || !confirmCancel || !confirmOk || !undoBox || !undoText || !undoButton || !undoLive) return;
  const undoMs = 5000; // chat-folders.ts undoWindowMs: the main process's clock decides, this only hides the toast
  const note = by('folder-note'); // MSGR-11.98-DESKTOP: the visible (non-live) failure line; absent markup: announced only
  // MSGR-13.7-DESKTOP: the row menu's conversation actions and the chat delete confirm (absent markup: the menu is Move to folder only).
  const act = { pin: by('row-menu-pin'), read: by('row-menu-read'), window: by('row-menu-window'), remove: by('row-menu-delete') };
  const rowActions = by('row-menu-actions'), chatBox = by('chat-delete-confirm'), chatName = by('chat-delete-name');
  const chatCancel = by('chat-delete-cancel'), chatOk = by('chat-delete-ok'), multiToggle = by('multi-toggle');
  // MSGR-15.7-DESKTOP: Block / Unblock for a direct row (block.js acts on it; absent markup: no such item).
  act.block = by('row-menu-block');
  act.disband = by('row-menu-disband');
  act.mute = by('row-menu-mute');
  act.notify = by('row-menu-notify'); // MSGR-16.7-DESKTOP: chat-mute.js labels, shows and handles it (a notification mute, not this window's sound mute)
  const actions = rowActions && act.pin && act.read && act.window && act.remove && chatBox && chatName && chatCancel && chatOk
    ? [act.pin, ...(act.mute ? [act.mute] : []), ...(act.notify ? [act.notify] : []), act.read, act.window, ...(act.block ? [act.block] : []), act.remove, ...(act.disband ? [act.disband] : [])] : [];
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const count = (n, max) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(max, Math.round(n))) : 0);
  const say = (text) => write(status, text);
  const up = (node, stop, ok) => { for (let n = node; n && n !== stop; n = n.parentNode) if (ok(n)) return n; return null; };

  // Window-local sound mutes, keyed by the same opaque ref as the menu, never by a row position or a title.
  const soundMutes = new Set();
  // MSGR-11.164-DESKTOP: the state is also SHOWN (workspace.css's data-muted="true" rule) and said in the row's accessible name,
  // which overrides the CSS text for assistive tech. chats.js rewrites that name on each repaint, before data-state moves.
  // Only a name this script wrote is stripped (a chat title may itself end in the suffix).
  const mutedSuffix = ', sounds muted', named = new WeakMap();
  const markMuted = (row, on) => {
    const was = row.dataset.muted;
    row.dataset.muted = String(on);
    // MSGR-22.5-DESKTOP: a changed mute is told to chats.js (a muted row never shows typing) BEFORE the name below is
    // re-derived, so the name chats.js rewrites is the one this suffix logic then reads.
    if (was !== row.dataset.muted) row.dispatchEvent(new CustomEvent('msgr:muted', { bubbles: true }));
    const name = row.getAttribute('aria-label');
    if (typeof name !== 'string') return;
    const base = named.get(row) === name ? name.slice(0, -mutedSuffix.length) : name, next = on ? base + mutedSuffix : base;
    if (next !== name) row.setAttribute('aria-label', next);
    if (on) named.set(row, next); else named.delete(row);
  };
  const reflectSoundMutes = () => {
    if (rows.dataset.state === 'unlinked') soundMutes.clear();
    if (rows.dataset.state !== 'linked' && rows.dataset.state !== 'unlinked') return;
    const present = new Set(Array.from(rows.children).map((r) => r.dataset.ref));
    for (const ref of soundMutes) if (!present.has(ref)) soundMutes.delete(ref);
    for (const row of rows.children) markMuted(row, soundMutes.has(row.dataset.ref));
  };
  // A completed list answer, rather than transient node moves, decides which chats still exist.
  new MutationObserver(reflectSoundMutes).observe(rows, { attributes: true, attributeFilter: ['data-state'] });
  reflectSoundMutes();

  // Until the first answer (and whenever unlinked) the strip is the two fixed tabs index.html bundles.
  const fixed = () => [{ ref: 'all', kind: 'all', name: '', chats: 0, rows: new Set() }, { ref: 'unread', kind: 'unread', name: '', chats: 0, rows: new Set() }];
  let linked = false, revision = null, tabs = fixed(), active = 'all', focusRef = 'all';
  const tabOf = (ref) => tabs.find((t) => t.ref === ref) ?? null;
  const user = () => tabs.filter((t) => t.kind === 'user');
  const label = (t) => (t.kind === 'all' ? 'All' : t.kind === 'unread' ? 'Unread' : t.name);

  // The filter: the selected tab's rows show, the others are hidden (All: every row). Re-applied whenever the rows change.
  const filter = () => {
    const t = tabOf(active), keep = t === null || t.kind === 'all' ? null : t.rows;
    for (const row of rows.children) { const hide = keep !== null && !keep.has(row.dataset.ref ?? ''); if (row.hidden !== hide) row.hidden = hide; }
    if (adds) for (const slot of adds.children) { const hide = keep !== null && !keep.has(slot.dataset.row ?? ''); if (slot.hidden !== hide) slot.hidden = hide; }
  };
  new MutationObserver(filter).observe(rows, { childList: true });
  if (adds) new MutationObserver(filter).observe(adds, { childList: true });

  // The strip, kept by ref: built once, re-labelled and re-ordered in place.
  const made = new Map(Array.from(strip.children).filter((b) => b.dataset.ref).map((b) => [b.dataset.ref, b]));
  const paintStrip = () => {
    if (!tabOf(active)) { active = 'all'; strip.dataset.active = active; }
    if (!tabOf(focusRef)) focusRef = active;
    const keep = new Set(tabs.map((t) => t.ref));
    for (const [ref, b] of made) if (!keep.has(ref)) { b.remove(); made.delete(ref); }
    tabs.forEach((t, i) => {
      let b = made.get(t.ref);
      if (!b) { b = el('button', 'chip'); b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-controls', 'chat-rows'); made.set(t.ref, b); }
      // MSGR-11.77-DESKTOP: a long name is cut to one line by workspace.css .chip; the title still shows it whole on hover.
      b.dataset.ref = t.ref; b.dataset.kind = t.kind; write(b, label(t));
      const full = t.kind === 'user' ? t.name : ''; if (b.title !== full) b.title = full;
      b.setAttribute('aria-selected', String(t.ref === active)); b.tabIndex = t.ref === focusRef ? 0 : -1;
      if (t.kind === 'user') b.setAttribute('aria-haspopup', 'menu'); else b.removeAttribute('aria-haspopup');
      if (strip.children[i] !== b) strip.insertBefore(b, strip.children[i] ?? null);
    });
    filter();
  };
  const select = (ref) => { active = ref; focusRef = ref; paintStrip(); strip.dataset.active = ref; };
  const focusTab = (ref) => { focusRef = ref; paintStrip(); made.get(ref)?.focus(); };

  // Settings > Chat folders.
  const listed = new Map();
  let editing = null;
  const paintSettings = () => {
    settings.hidden = !linked;
    const folders = user(), keep = new Set(folders.map((t) => t.ref));
    for (const [ref, p] of listed) if (!keep.has(ref)) { p.item.remove(); listed.delete(ref); }
    folders.forEach((t, i) => {
      let p = listed.get(t.ref);
      if (!p) {
        const item = el('li', 'devices-item folders-item'), name = el('span', 'folders-name'), size = el('span', 'folders-count');
        const edit = el('button', 'devices-button', 'Edit'), moveUp = el('button', 'devices-button', 'Move up'), moveDown = el('button', 'devices-button', 'Move down');
        const remove = el('button', 'devices-button', 'Delete');
        for (const b of [edit, moveUp, moveDown, remove]) b.type = 'button';
        edit.dataset.action = 'edit'; moveUp.dataset.action = 'up'; moveDown.dataset.action = 'down'; remove.dataset.action = 'delete';
        item.setAttribute('draggable', 'true'); item.tabIndex = 0; item.append(name, size, edit, moveUp, moveDown, remove);
        p = { item, name, size, edit, moveUp, moveDown, remove };
        listed.set(t.ref, p);
      }
      p.item.dataset.ref = t.ref; write(p.name, t.name); write(p.size, t.chats === 1 ? '1 chat' : `${t.chats} chats`);
      p.edit.setAttribute('aria-label', `Rename ${t.name}`); p.moveUp.setAttribute('aria-label', `Move ${t.name} up`); p.moveDown.setAttribute('aria-label', `Move ${t.name} down`);
      p.remove.setAttribute('aria-label', `Delete ${t.name}`);
      p.moveUp.disabled = i === 0; p.moveDown.disabled = i === folders.length - 1;
      if (list.children[i] !== p.item) list.insertBefore(p.item, list.children[i] ?? null);
    });
    if (editing !== null && !keep.has(editing)) closeEditor(false);
  };

  /** Indices 0..n-1 of chats.folder, requested together (the main process serves them from one snapshot). */
  const refresh = async () => {
    const s = await bridge.invoke('chats.folders', {}).catch(() => null);
    if (s !== null) linked = s.linked === true;
    if (s !== null && s.revision !== revision) {
      const n = linked ? count(s.tabs, 102) : 0;
      const got = await Promise.all(Array.from({ length: n }, (_, index) => bridge.invoke('chats.folder', { index }).catch(() => null)));
      if (got.every((t) => t && t.found === true && typeof t.ref === 'string' && t.ref !== '')) {
        const answer = got.map((t) => ({ ref: t.ref, kind: t.kind, name: typeof t.name === 'string' ? t.name : '', chats: count(t.chats, 100000),
          rows: new Set(typeof t.rows === 'string' && t.rows !== '' ? t.rows.split(' ') : []) }));
        // The fixed tabs are always first and last; an answer that does not keep them is not shown.
        tabs = linked && answer.length >= 2 && answer[0].kind === 'all' && answer[answer.length - 1].kind === 'unread' ? answer : fixed();
        revision = s.revision;
        paintStrip(); paintSettings();
      }
    }
    if (!linked) { closeMenu(menu, false); closeMenu(rowMenu, false); if (asking.ref !== null) closeConfirm(false); if (chatAsking.ref !== null) closeChatConfirm(false); hideUndo('unlinked'); showNote(''); }
    settings.hidden = !linked;
    strip.dataset.state = s === null ? 'unavailable' : linked ? 'linked' : 'unlinked';
    strip.dataset.answers = String(++answers);
  };
  let answers = 0;
  let timer = null, polling = false;
  // MSGR-11.77-DESKTOP: no poll while document.hidden; one at once on becoming visible, then the 1 s cadence again.
  const pollNow = () => { polling = true; const next = () => { polling = false; schedule(); }; void refresh().then(next, next); };
  const schedule = () => {
    if (timer !== null || polling || document.hidden) return;
    timer = setTimeout(() => { timer = null; if (!document.hidden) pollNow(); }, 1000);
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden && timer === null && !polling) pollNow(); });
  const reload = () => { revision = null; return refresh(); };

  // Menus: one open at a time; the opener gets focus back when one closes by key.
  const open = { node: null, ref: null, opener: null };
  const entries = (node) => (node === menu ? [items.edit, items.reorder, items.remove] : [...actions.filter((b) => !b.hidden), ...Array.from(rowItems.children)]);
  function closeMenu(node, restore) {
    if (node.hidden) return;
    node.hidden = true; node.dataset.state = 'closed';
    const opener = open.opener;
    if (open.node === node) { open.node = null; open.ref = null; open.opener = null; }
    if (opener) opener.setAttribute('aria-expanded', 'false');
    if (restore && opener) opener.focus();
  }
  const showMenu = (node, ref, opener, how) => {
    if (open.node && open.node !== node) closeMenu(open.node, false);
    open.node = node; open.ref = ref; open.opener = opener;
    node.hidden = false; node.dataset.state = `open-${how}`; opener.setAttribute('aria-expanded', 'true');
    entries(node)[0]?.focus();
  };
  const openFolderMenu = (b, how) => {
    if (!b || b.dataset.kind !== 'user') return;
    focusRef = b.dataset.ref; paintStrip();
    showMenu(menu, b.dataset.ref, b, how);
  };
  const openRowMenu = (row, how) => {
    if (!row || !linked) return;
    const ref = row.dataset.ref ?? '', holder = user().find((t) => t.rows.has(ref)) ?? null;
    const item = (text, folder, role = 'menuitem') => {
      const b = el('button', 'folder-menu-item', text); b.type = 'button'; b.tabIndex = -1; b.setAttribute('role', role);
      if (folder === null) b.disabled = true; else b.dataset.folder = folder;
      return b;
    };
    const choices = user().map((t) => { const b = item(t.name, t.ref, 'menuitemradio'); b.setAttribute('aria-checked', String(t === holder)); return b; });
    if (holder) choices.push(item('Remove from folder', ''));
    // MSGR-11.77-DESKTOP review nit (no-folders menu not closable by keyboard): declined, the MSGR-13.7 chat actions come first
    // in entries(), so showMenu focuses Pin and Escape / Tab close the menu; this disabled placeholder is never focused.
    if (choices.length === 0) choices.push(item('No folders yet. Create one in Settings > Chat folders.', null));
    rowItems.replaceChildren(...choices);
    // MSGR-13.7-DESKTOP: Pin or Unpin from the row's own converged state; Open in new window only where multi-chat runs.
    if (actions.length) { const pinned = row.dataset.pinned === 'true'; write(act.pin, pinned ? 'Unpin' : 'Pin'); act.pin.dataset.onTop = String(!pinned); act.window.hidden = !multiToggle || !adds; }
    if (act.mute) write(act.mute, soundMutes.has(ref) ? 'Unmute sounds' : 'Mute sounds until window closes');
    rowMenu.dataset.ref = ref;
    if (actions.length && act.block) labelBlock(ref, row.dataset.kind === 'direct');
    if (act.disband) {
      act.disband.hidden = true;
      if (row.dataset.kind === 'direct' || row.dataset.kind === 'group') {
        void bridge.invoke('chats.disbandAllowed', { ref }).then((answer) => {
          if (open.ref === ref && !rowMenu.hidden) act.disband.hidden = answer?.done !== true;
        }).catch(() => {});
      }
    }
    showMenu(rowMenu, ref, row, how);
  };
  // MSGR-15.7-DESKTOP: the item shows only for a direct row, once ONE chats.blockStatus for the ref the menu was opened on said
  // known (Block / Unblock from its answer); an answer for a menu opened since is dropped.
  function labelBlock(ref, direct) {
    act.block.hidden = true; delete act.block.dataset.blocked;
    if (!direct) return;
    void bridge.invoke('chats.blockStatus', { ref }).catch(() => null).then((s) => {
      if (!s || s.known !== true || open.node !== rowMenu || open.ref !== ref) return;
      write(act.block, s.blocked === true ? 'Unblock' : 'Block'); act.block.dataset.blocked = String(s.blocked === true); act.block.hidden = false;
    });
  }
  const menuKeys = (node) => (event) => {
    const list = entries(node).filter((b) => !b.disabled), at = list.indexOf(event.target);
    const moves = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 };
    if (Object.hasOwn(moves, event.key) && list.length > 0) { event.preventDefault(); list[(moves[event.key] + list.length) % list.length].focus(); return; }
    if (event.key === 'Escape') { event.preventDefault(); closeMenu(node, true); return; }
    if (event.key === 'Tab') closeMenu(node, false);
  };
  menu.addEventListener('keydown', menuKeys(menu));
  rowMenu.addEventListener('keydown', menuKeys(rowMenu));
  // A press anywhere outside an open menu (and its opener) closes it.
  document.addEventListener('click', (event) => {
    if (open.node && !up(event.target, null, (n) => n === open.node || n === open.opener)) closeMenu(open.node, false);
  });

  // The strip: selection, roving focus, the context menu (right-click, press-and-hold, Shift+F10 / ContextMenu).
  const tabAt = (target) => up(target, strip, (n) => n.parentNode === strip);
  let hold = null, held = false;
  const cancelHold = () => { if (hold !== null) { clearTimeout(hold); hold = null; } };
  strip.addEventListener('click', (event) => {
    const b = tabAt(event.target);
    if (!b) return;
    if (held) { held = false; return; } // the release of a hold that opened the menu selects nothing
    select(b.dataset.ref);
  });
  strip.addEventListener('contextmenu', (event) => {
    const b = tabAt(event.target);
    event.preventDefault?.(); cancelHold();
    openFolderMenu(b, 'context');
  });
  strip.addEventListener('pointerdown', (event) => {
    const b = tabAt(event.target);
    cancelHold(); held = false;
    if (!b || b.dataset.kind !== 'user' || (event.button !== undefined && event.button !== 0)) return;
    hold = setTimeout(() => { hold = null; held = true; openFolderMenu(b, 'hold'); }, holdMs);
  });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) strip.addEventListener(type, cancelHold);
  strip.addEventListener('keydown', (event) => {
    const b = tabAt(event.target);
    if (!b) return;
    const order = tabs.map((t) => t.ref), at = order.indexOf(b.dataset.ref);
    const moves = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: order.length - 1 };
    if (Object.hasOwn(moves, event.key)) { event.preventDefault(); focusTab(order[(moves[event.key] + order.length) % order.length]); return; }
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey === true)) { event.preventDefault(); openFolderMenu(b, 'key'); }
  });

  // The folder menu's items.
  const goSettings = () => { if (document.body.dataset.view !== 'settings') railSettings?.click(); };
  items.remove.addEventListener('click', () => { const ref = open.ref, opener = open.opener; closeMenu(menu, false); if (ref !== null) askDelete(ref, opener, 'tab'); });

  // MSGR-13.5-DESKTOP: the delete confirm dialog and the Undo toast.
  const asking = { ref: null, name: '', opener: null, from: null };
  const announce = (text) => write(undoLive, text);
  const showNote = (text) => { if (note) { write(note, text); note.hidden = text === ''; } };
  const askDelete = (ref, opener, from) => {
    const t = tabOf(ref);
    if (!t || t.kind !== 'user') return;
    hideUndo('replaced'); showNote(''); // MSGR-11.98-DESKTOP: no toast left over (or clickable through) the modal
    asking.ref = ref; asking.name = t.name; asking.opener = opener; asking.from = from;
    write(confirmName, t.name); confirmBox.hidden = false; confirmBox.dataset.state = 'open';
    confirmCancel.focus();
  };
  const closeConfirm = (restore) => {
    const opener = asking.opener;
    asking.ref = null; asking.opener = null; confirmBox.hidden = true; confirmBox.dataset.state = 'closed';
    if (restore) opener?.focus();
  };
  const cancelDelete = () => { if (asking.ref === null) return; closeConfirm(true); confirmBox.dataset.answer = 'cancelled'; };
  confirmCancel.addEventListener('click', cancelDelete);
  // Only Escape and Tab are handled: Enter / Space activate the focused button natively (a trusted click), nothing else acts.
  confirmBox.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); cancelDelete(); return; }
    if (event.key === 'Tab') { event.preventDefault(); (event.target === confirmCancel ? confirmOk : confirmCancel).focus(); }
  });
  // MSGR-11.98-DESKTOP: a press inside the dialog off its two buttons leaves focus outside the trap; it goes back to Cancel.
  confirmBox.addEventListener('click', (event) => { if (asking.ref !== null && event.target !== confirmCancel && event.target !== confirmOk) confirmCancel.focus(); });
  let undoTimer = null;
  const restored = { ref: null, from: null, back: null };
  const visible = (n) => { for (let e = n; e; e = e.parentNode) { if (e === document.body) return true; if (e.hidden) return false; } return false; };
  const hideUndo = (state) => {
    if (undoTimer !== null) { clearTimeout(undoTimer); undoTimer = null; }
    if (undoBox.hidden) return;
    const had = undoBox.contains(document.activeElement);
    undoBox.hidden = true; undoBox.dataset.state = state;
    // MSGR-11.98-DESKTOP: focus never stays in the hidden toast (it would drop to <body>): back where the delete left it.
    if (had) (visible(restored.back) ? restored.back : made.get(active))?.focus();
  };
  // MSGR-11.98-DESKTOP: keyboard focus or the pointer on the toast pauses its timer; once both left it runs undoMs again.
  // The main process's own window is never extended: a late Undo answers "no longer available".
  const paused = { focus: false, pointer: false };
  const armUndo = () => {
    if (undoTimer !== null) { clearTimeout(undoTimer); undoTimer = null; }
    if (!undoBox.hidden && !paused.focus && !paused.pointer) undoTimer = setTimeout(() => { undoTimer = null; hideUndo('expired'); }, undoMs);
  };
  for (const [type, key, on] of [['focusin', 'focus', true], ['focusout', 'focus', false], ['pointerenter', 'pointer', true], ['pointerleave', 'pointer', false]]) {
    undoBox.addEventListener(type, () => { paused[key] = on; armUndo(); });
  }
  confirmOk.addEventListener('click', async (event) => {
    if (event.isTrusted !== true || asking.ref === null) return; // a script-made click deletes nothing
    const { ref, name, from } = asking, at = user().findIndex((t) => t.ref === ref);
    closeConfirm(false);
    hideUndo('replaced');
    const r = await bridge.invoke('chats.folderDelete', { ref }).catch(() => null);
    const ok = r !== null && r.done === true;
    if (ok && active === ref) { active = 'all'; strip.dataset.active = active; }
    await reload();
    if (from === 'settings') { const rest = user(); (rest.length > 0 ? listed.get(rest[Math.min(at, rest.length - 1)].ref)?.item : newName)?.focus(); }
    else focusTab(ok ? active : (tabOf(ref) ? ref : active));
    confirmBox.dataset.answer = ok ? 'done' : 'refused';
    // MSGR-11.77-DESKTOP review nit (silent failed delete): declined, already said and shown here since MSGR-11.98 R6.
    if (!ok) { announce(`Couldn't delete ${name}.`); showNote(`Couldn't delete ${name}.`); return; }
    restored.ref = ref; restored.from = from; restored.back = document.activeElement;
    write(undoText, `${name} deleted. Its chats are still in All.`); announce(`${name} deleted. Undo is available for 5 seconds: Control or Command Z.`);
    showNote(''); undoBox.hidden = false; undoBox.dataset.state = 'shown';
    paused.focus = undoBox.contains(document.activeElement); paused.pointer = false; armUndo();
  });
  const undoNow = async () => {
    if (undoBox.hidden) return;
    const { ref, from } = restored;
    hideUndo('asked');
    const r = await bridge.invoke('chats.folderUndo', {}).catch(() => null);
    const ok = r !== null && r.done === true;
    await reload();
    if (from === 'settings') (ok ? listed.get(ref)?.item : newName)?.focus(); else focusTab(ok && tabOf(ref) ? ref : active);
    announce(ok ? 'Folder restored.' : 'Undo is no longer available.'); showNote(ok ? '' : 'Undo is no longer available.');
    undoBox.dataset.state = ok ? 'restored' : 'unavailable';
  };
  undoButton.addEventListener('click', undoNow);
  // MSGR-11.98-DESKTOP: the toast is the document's last node, so Tab alone may not reach it within undoMs. While it shows,
  // a trusted Ctrl/Cmd+Z anywhere outside a text field (the field's own undo wins) and outside a modal is its Undo, without
  // moving focus first (button aria-keyshortcuts; the deleted announcement names the keys).
  const typing = (n) => n?.tagName === 'INPUT' || n?.tagName === 'TEXTAREA' || n?.isContentEditable === true;
  document.addEventListener('keydown', (event) => {
    if (undoBox.hidden || event.isTrusted !== true || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    if (String(event.key).toLowerCase() !== 'z' || typing(event.target) || asking.ref !== null || (chatBox && !chatBox.hidden)) return;
    event.preventDefault();
    undoNow();
  });
  items.edit.addEventListener('click', () => { const ref = open.ref; closeMenu(menu, false); if (ref !== null) { goSettings(); openEditor(ref); } });
  items.reorder.addEventListener('click', () => { const ref = open.ref; closeMenu(menu, false); if (ref !== null) { goSettings(); listed.get(ref)?.item.focus(); } });

  // Chat rows: the Move to folder menu.
  const rowAt = (target) => up(target, rows, (n) => n.parentNode === rows);
  rows.addEventListener('contextmenu', (event) => { const row = rowAt(event.target); if (!row) return; event.preventDefault?.(); openRowMenu(row, 'context'); });
  rows.addEventListener('keydown', (event) => {
    if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey === true)) return;
    const row = rowAt(event.target);
    if (row) { event.preventDefault(); openRowMenu(row, 'key'); }
  });
  rowItems.addEventListener('click', async (event) => {
    const b = up(event.target, rowItems, (n) => n.parentNode === rowItems), rowRef = open.ref, opener = open.opener;
    if (!b || b.disabled || rowRef === null) return;
    closeMenu(rowMenu, false);
    const r = await bridge.invoke('chats.folderMove', { rowRef, folderRef: b.dataset.folder ?? '' }).catch(() => null), ok = r !== null && r.done === true;
    await reload();
    opener?.focus();
    // MSGR-11.77-DESKTOP: a refused move is said and shown, as a refused delete is (#folder-undo-live + #folder-note).
    const failed = ok ? '' : `Couldn't move ${opener?.dataset.title || 'this chat'}.`;
    if (!ok) announce(failed);
    showNote(failed);
    rowMenu.dataset.moved = ok ? 'done' : 'refused';
  });

  // MSGR-13.7-DESKTOP: the row menu's Pin / Unpin (chats.pin), Mark as read (the existing messages.read), Open in new window
  // (multichat.js's own Multi toggle and "+N" path, so its 3 / 4 column limit decides) and Delete (this device only; confirms
  // first, then chats.delete). Every action targets the ref the menu was OPENED on (open.ref), never a row position, so rows
  // reordering while the menu is open cannot turn it onto another chat. The rows re-order / leave on chats.js's next poll.
  const rowFor = (ref) => Array.from(rows.children).find((r) => r.dataset.ref === ref) ?? null;
  let acted = 0;
  /** Opens `ref` as the next multi-chat column (turning Multi on first): 'opened', 'focused' (already open) or 'full'. */
  const openWindow = (ref) => {
    if (multiToggle.getAttribute('aria-pressed') !== 'true') multiToggle.click();
    const add = Array.from(adds.children).find((s) => s.dataset.row === ref)?.children[0], row = rowFor(ref);
    if (add && !add.hidden) { add.click(); return 'opened'; }
    if (row && (row.dataset.openSlot !== undefined || row.getAttribute('aria-selected') === 'true')) { row.click(); return 'focused'; }
    return 'full'; // at the limit: multichat.js's hint says so; nothing is replaced
  };
  const chatAction = async (b, ref) => {
    let outcome = 'refused';
    if (b === act.pin) outcome = (await bridge.invoke('chats.pin', { ref, onTop: b.dataset.onTop === 'true' }).catch(() => null))?.done === true ? 'done' : 'refused';
    else if (b === act.mute) {
      const row = rowFor(ref);
      if (row && rows.dataset.state === 'linked') {
        if (soundMutes.has(ref)) soundMutes.delete(ref); else soundMutes.add(ref);
        markMuted(row, soundMutes.has(ref));
        outcome = 'done';
      }
    } else if (b === act.read) outcome = (await bridge.invoke('messages.read', { chatRef: ref }).catch(() => null))?.done === true ? 'done' : 'refused';
    else outcome = openWindow(ref);
    // MSGR-11.99-DESKTOP: Open in new window too: multichat.js moves no focus, so the hidden menu item would keep it (-> body).
    rowFor(ref)?.focus();
    // The menu may have reopened for another chat during the round trip: its current data-ref is not this answer's ref.
    rowMenu.dataset.actionRef = ref;
    rowMenu.dataset.action = `${b.id.slice('row-menu-'.length)}-${outcome}`; rowMenu.dataset.acted = String(++acted);
  };
  if (actions.length) rowActions.addEventListener('click', (event) => {
    const b = up(event.target, rowActions, (n) => n.parentNode === rowActions), ref = open.ref, opener = open.opener;
    if (!b || b.disabled || b.hidden || ref === null) return;
    if (b === act.mute && event.isTrusted !== true) return;
    closeMenu(rowMenu, false);
    if (b === act.notify) return; // MSGR-16.7-DESKTOP: chat-mute.js opened its mute menu (or sent its one unmute) from the item's own click
    if (b === act.block) return; // MSGR-15.7-DESKTOP: block.js opened its confirm from the item's own click (before this bubbled here)
    if (b === act.remove || b === act.disband) askChatDelete(ref, opener, b === act.disband); else void chatAction(b, ref);
  });
  const chatAsking = { ref: null, opener: null, disband: false };
  const chatVerb = by('chat-delete-verb'), chatSuffix = by('chat-delete-suffix'), chatCopy = by('chat-delete-copy');
  const localCopy = chatCopy?.textContent;
  const askChatDelete = (ref, opener, disband) => {
    const row = rowFor(ref);
    if (!row) return;
    chatAsking.ref = ref; chatAsking.opener = opener; chatAsking.disband = disband;
    if (chatVerb && chatSuffix && chatCopy) {
      write(chatVerb, disband ? 'Disband' : 'Delete');
      write(chatSuffix, disband ? '?' : ' on this computer?');
      write(chatOk, disband ? 'Disband' : 'Delete');
      write(chatCopy, !disband ? localCopy : row.dataset.kind === 'group'
        ? 'This removes the group and its messages for every member.'
        : 'This removes the conversation and its messages for both people.');
    }
    write(chatName, row.dataset.title || 'Unknown'); chatBox.hidden = false; chatBox.dataset.state = 'open';
    chatCancel.focus();
  };
  function closeChatConfirm(restore) {
    const opener = chatAsking.opener;
    chatAsking.ref = null; chatAsking.opener = null; chatBox.hidden = true; chatBox.dataset.state = 'closed';
    if (restore) opener?.focus();
  }
  const cancelChatDelete = () => { if (chatAsking.ref === null) return; closeChatConfirm(true); chatBox.dataset.answer = 'cancelled'; };
  if (actions.length) {
    chatCancel.addEventListener('click', cancelChatDelete);
    // As the folder confirm: only Escape and Tab are handled; Enter / Space activate the focused button natively (a trusted click).
    chatBox.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); cancelChatDelete(); return; }
      if (event.key === 'Tab') { event.preventDefault(); (event.target === chatCancel ? chatOk : chatCancel).focus(); }
    });
    chatOk.addEventListener('click', async (event) => {
      if (event.isTrusted !== true || chatAsking.ref === null) return; // a script-made click deletes nothing
      const { ref, disband } = chatAsking, list = Array.from(rows.children).filter((r) => !r.hidden), at = list.findIndex((r) => r.dataset.ref === ref);
      const name = chatName.textContent, next = list[at + 1] ?? list[at - 1] ?? null;
      closeChatConfirm(false);
      const request = disband ? bridge.invoke('chats.disband', { ref }) : bridge.invoke('chats.delete', { ref });
      const ok = (await request.catch(() => null))?.done === true;
      // Reconcile the list now so the selected conversation closes as soon as the deletion succeeds.
      if (ok) rows.dispatchEvent(new CustomEvent('msgr:chats-refresh'));
      // Focus goes to the chat after it (else before it), never to a removed node.
      // MSGR-11.99-DESKTOP: the only visible row (the only chat, or a folder tab's last) falls back to the active tab.
      (ok ? next ?? made.get(active) : rowFor(ref))?.focus();
      announce(disband
        ? (ok ? `${name} disbanded.` : `Couldn't disband ${name}.`)
        : (ok ? `${name} deleted on this computer.` : `Couldn't delete ${name}.`));
      chatBox.dataset.answer = ok ? 'done' : 'refused';
    });
  }

  // Settings: rename (inline), reorder (drag or keyboard), create.
  function openEditor(ref) {
    const t = tabOf(ref);
    if (!t || t.kind !== 'user') return;
    editing = ref; editor.hidden = false; editName.value = t.name; editName.focus();
    settings.dataset.editing = ref;
  }
  function closeEditor(restore) {
    const ref = editing;
    editing = null; editor.hidden = true; editName.value = ''; delete settings.dataset.editing;
    if (restore && ref !== null) listed.get(ref)?.edit.focus();
  }
  const answered = (state) => { settings.dataset.state = state; };
  const saveEdit = async () => {
    const ref = editing;
    if (ref === null) return;
    const r = await bridge.invoke('chats.folderRename', { ref, name: String(editName.value) }).catch(() => null);
    if (r && r.done === true) { closeEditor(true); say('Folder renamed.'); await reload(); answered('renamed'); return; }
    say('Couldn\'t rename this folder. Use a name of up to 256 characters that no other folder has.'); answered('refused');
  };
  // Only Enter and Escape are handled in the field: every other key (Delete, Backspace, arrows) edits the text.
  editName.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); void saveEdit(); }
    else if (event.key === 'Escape') { event.preventDefault(); closeEditor(true); answered('cancelled'); }
  });
  editSave.addEventListener('click', () => { void saveEdit(); });
  editCancel.addEventListener('click', () => { closeEditor(true); answered('cancelled'); });
  const reorder = async (ref, to) => {
    const order = user().map((t) => t.ref), from = order.indexOf(ref);
    if (from < 0 || to < 0 || to >= order.length || to === from) return;
    order.splice(from, 1); order.splice(to, 0, ref);
    const r = await bridge.invoke('chats.folderReorder', { refs: order.join(' ') }).catch(() => null);
    await reload();
    listed.get(ref)?.item.focus();
    const ok = r !== null && r.done === true;
    if (!ok) say('Couldn\'t reorder the folders.'); // MSGR-11.77-DESKTOP: said in #folders-status, as a refused rename / create is
    answered(ok ? 'reordered' : 'refused');
  };
  const itemAt = (target) => up(target, list, (n) => n.parentNode === list);
  list.addEventListener('click', (event) => {
    const b = up(event.target, list, (n) => n.dataset?.action !== undefined), item = itemAt(event.target);
    if (!b || !item) return;
    const ref = item.dataset.ref, at = user().findIndex((t) => t.ref === ref);
    if (b.dataset.action === 'edit') openEditor(ref);
    else if (b.dataset.action === 'delete') askDelete(ref, b, 'settings');
    else void reorder(ref, b.dataset.action === 'up' ? at - 1 : at + 1);
  });
  list.addEventListener('keydown', (event) => {
    const item = itemAt(event.target);
    if (!item || event.target !== item || event.altKey !== true || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    const at = user().findIndex((t) => t.ref === item.dataset.ref);
    void reorder(item.dataset.ref, event.key === 'ArrowUp' ? at - 1 : at + 1);
  });
  let dragged = null;
  list.addEventListener('dragstart', (event) => { const item = itemAt(event.target); dragged = item ? item.dataset.ref : null; event.dataTransfer?.setData?.('text/plain', ''); });
  list.addEventListener('dragover', (event) => { if (dragged !== null && itemAt(event.target)) event.preventDefault(); });
  list.addEventListener('drop', (event) => {
    const item = itemAt(event.target), ref = dragged;
    dragged = null;
    if (!item || ref === null) return;
    event.preventDefault();
    void reorder(ref, user().findIndex((t) => t.ref === item.dataset.ref));
  });
  list.addEventListener('dragend', () => { dragged = null; });
  const make = async () => {
    const name = String(newName.value);
    const r = await bridge.invoke('chats.folderCreate', { name }).catch(() => null);
    if (r && r.done === true) { newName.value = ''; say('Folder created.'); await reload(); answered('created'); return; }
    say('Couldn\'t create this folder. Use a name of up to 256 characters that no other folder has (at most 100 folders).'); answered('refused');
  };
  create.addEventListener('click', () => { void make(); });
  newName.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); void make(); } });

  pollNow();
})();
