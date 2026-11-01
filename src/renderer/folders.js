'use strict';
// Chat folders (MSGR-13.4-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority is the frozen
// window.msgr.invoke bridge over chats.folders / chats.folder (the tabs) and chats.folderCreate / folderRename /
// folderReorder / folderDelete / folderMove (the writes); a folder and a chat cross only as opaque refs, and the main
// process re-derives every ref it is sent. It renders:
//   - the tab strip above the rows (#folder-tabs, the design of record's pills, Desktop.dc.html): All first, the user folders
//     in order, Unread last; role="tab" buttons with a roving tabindex (ArrowLeft/ArrowRight/Home/End move focus, Enter/Space
//     or a click selects). The selected tab filters #chat-rows (and multichat.js's #chat-row-adds slots) by hiding the rows it
//     does not hold: All hides nothing, so every chat is always reachable there. A tab that disappears falls back to All.
//   - the folder menu (#folder-menu: Edit, Reorder, Delete), opened ONLY on a user tab by a right-click (contextmenu), a
//     press-and-hold (pointerdown held for holdMs) or Shift+F10 / the ContextMenu key on the focused tab; the fixed tabs open
//     nothing. Focus moves to its first item; ArrowUp/ArrowDown/Home/End move it, Escape (or Tab) closes it and returns focus
//     to the tab. Delete deletes that folder (its chats stay in All); Edit and Reorder open Settings > Chat folders on it.
//     No key is a destructive shortcut: Delete/Backspace are never handled anywhere here, so in a text field they only edit.
//   - the chat-row menu (#row-menu, right-click or Shift+F10 / ContextMenu on a row): "Move to folder" lists the user folders
//     (the one holding the chat marked) and "Remove from folder"; a choice is one chats.folderMove.
//   - Settings > Chat folders (#folders): the folders in order with their chat count, Edit (rename inline in #folders-rename:
//     Enter saves, Escape cancels; the field is a plain text input), drag-to-reorder (dragstart/dragover/drop) and the
//     keyboard equivalent (Move up / Move down, or Alt+ArrowUp / Alt+ArrowDown on a folder), and create (#folders-new-name +
//     Create folder, or Enter). Hidden while this computer is not linked.
// The main process does not push: chats.folders is polled once a second (one timer at a time) and the tabs are refetched in
// one batch only when its revision changed. A failed poll changes nothing. Text is written with textContent only. Signals:
// #folder-tabs data-state once per poll answer; #folder-menu / #row-menu data-state per open/close; #folders data-state per
// write answer.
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
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const count = (n, max) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(max, Math.round(n))) : 0);
  const say = (text) => write(status, text);
  const up = (node, stop, ok) => { for (let n = node; n && n !== stop; n = n.parentNode) if (ok(n)) return n; return null; };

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
    if (!tabOf(active)) active = 'all';
    if (!tabOf(focusRef)) focusRef = active;
    const keep = new Set(tabs.map((t) => t.ref));
    for (const [ref, b] of made) if (!keep.has(ref)) { b.remove(); made.delete(ref); }
    tabs.forEach((t, i) => {
      let b = made.get(t.ref);
      if (!b) { b = el('button', 'chip'); b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-controls', 'chat-rows'); made.set(t.ref, b); }
      b.dataset.ref = t.ref; b.dataset.kind = t.kind; write(b, label(t));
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
        for (const b of [edit, moveUp, moveDown]) b.type = 'button';
        edit.dataset.action = 'edit'; moveUp.dataset.action = 'up'; moveDown.dataset.action = 'down';
        item.setAttribute('draggable', 'true'); item.tabIndex = 0; item.append(name, size, edit, moveUp, moveDown);
        p = { item, name, size, edit, moveUp, moveDown };
        listed.set(t.ref, p);
      }
      p.item.dataset.ref = t.ref; write(p.name, t.name); write(p.size, t.chats === 1 ? '1 chat' : `${t.chats} chats`);
      p.edit.setAttribute('aria-label', `Rename ${t.name}`); p.moveUp.setAttribute('aria-label', `Move ${t.name} up`); p.moveDown.setAttribute('aria-label', `Move ${t.name} down`);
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
    if (!linked) { closeMenu(menu, false); closeMenu(rowMenu, false); }
    settings.hidden = !linked;
    strip.dataset.state = s === null ? 'unavailable' : linked ? 'linked' : 'unlinked';
    strip.dataset.answers = String(++answers);
  };
  let answers = 0;
  let timer = null;
  const schedule = () => {
    if (timer !== null) return;
    timer = setTimeout(() => { timer = null; void refresh().then(schedule, schedule); }, 1000);
  };
  const reload = () => { revision = null; return refresh(); };

  // Menus: one open at a time; the opener gets focus back when one closes by key.
  const open = { node: null, ref: null, opener: null };
  const entries = (node) => (node === menu ? [items.edit, items.reorder, items.remove] : Array.from(rowItems.children));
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
    if (choices.length === 0) choices.push(item('No folders yet. Create one in Settings > Chat folders.', null));
    rowItems.replaceChildren(...choices);
    showMenu(rowMenu, ref, row, how);
  };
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
  items.remove.addEventListener('click', async () => {
    const ref = open.ref;
    closeMenu(menu, false);
    if (ref === null) return;
    const r = await bridge.invoke('chats.folderDelete', { ref }).catch(() => null);
    if (active === ref) active = 'all';
    await reload();
    focusTab(active);
    menu.dataset.deleted = r && r.done === true ? 'done' : 'refused';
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
    const r = await bridge.invoke('chats.folderMove', { rowRef, folderRef: b.dataset.folder ?? '' }).catch(() => null);
    await reload();
    opener?.focus();
    rowMenu.dataset.moved = r && r.done === true ? 'done' : 'refused';
  });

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
    answered(r && r.done === true ? 'reordered' : 'refused');
  };
  const itemAt = (target) => up(target, list, (n) => n.parentNode === list);
  list.addEventListener('click', (event) => {
    const b = up(event.target, list, (n) => n.dataset?.action !== undefined), item = itemAt(event.target);
    if (!b || !item) return;
    const ref = item.dataset.ref, at = user().findIndex((t) => t.ref === ref);
    if (b.dataset.action === 'edit') openEditor(ref);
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

  void refresh().then(schedule, schedule);
})();
