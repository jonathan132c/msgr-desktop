'use strict';
// Keyboard shortcuts (MSGR-13.9-DESKTOP), as docs/product/desktop-spec.md's shortcut list. A classic deferred script (CSP
// script-src 'self') wrapped so it adds only the frozen, authority-free `window.msgrShortcuts`: no bridge, no storage, no network.
// It is the ONE place the table of chords lives and the ONE gate (`allowed`) every owner asks, so a chord never acts behind a dialog,
// while an IME composition is open or on a held key. The table (id, chord per platform, owner):
//   search Cmd/Ctrl+K | new N | next / prev chat Cmd+Option or Ctrl+Alt + Down / Up | focus1..4 Cmd/Ctrl+1..4 (Multi columns) |
//   open Cmd/Ctrl+Enter (the chat row in a new column) | close Cmd/Ctrl+W (the active column) | reply Cmd/Ctrl+R (quote.js) |
//   find Cmd/Ctrl+F (search in chat) | settings Cmd/Ctrl+, | lock Cmd/Ctrl+L (the main process: app-lock.ts) | send Enter, newline
//   Shift+Enter and edit-last Up in an empty composer (compose.js). Modifiers are STRICT per platform: macOS needs Meta and no Ctrl,
//   Windows / Linux need Ctrl and no Meta, so on macOS Ctrl+K / Ctrl+F / Ctrl+N stay the text field's Emacs keys. Shift never counts.
// The platform is read from navigator.userAgentData?.platform, else navigator.platform ('mac' for macOS only, anything else 'other').
// The gate refuses: an untrusted event, an open IME composition (isComposing, keyCode 229 or this script's own compositionstart
// / compositionend flag), a held key on a one-shot chord, any view but the workspace, a locked app, and any visible dialog, menu or
// toolbar (a fixed id list; test/shortcuts-gate-ui.test.mjs scans index.html so a new dialog cannot escape it). Field rule: in the
// composer every chord acts except Cmd/Ctrl+Enter; in any other input, textarea or editable only K, N, F and comma act.
// Columns are multichat.js's: 1..4, Enter and W send ONE synchronous `msgr:column` CustomEvent to #columns whose handler answers in
// detail.outcome. Signals: #workspace data-shortcut "<id>:<outcome>" and a data-shortcuts counter, written when a chord acted.
(() => {
  const by = (id) => document.getElementById(id);
  const nav = typeof navigator === 'object' && navigator !== null ? navigator : {};
  const mac = /^mac/i.test(String(nav.userAgentData?.platform || nav.platform || ''));
  const names = { ArrowDown: 'Down', ArrowUp: 'Up' };
  const chord = (o, key, platform) => `${o.mod === false ? '' : platform === 'mac' ? 'Cmd+' : 'Ctrl+'}${o.alt ? (platform === 'mac' ? 'Option+' : 'Alt+') : ''}${o.shift ? 'Shift+' : ''}${names[key] ?? (key.length === 1 ? key.toUpperCase() : key)}`;
  const row = (id, key, o = {}) => Object.freeze({ id, key, alt: o.alt === true, mod: o.mod !== false, shift: o.shift === true, repeat: o.repeat === true,
    field: o.field ?? 'composer', owner: o.owner ?? 'shortcuts.js', mac: chord(o, key, 'mac'), other: chord(o, key, 'other') });
  const table = Object.freeze([
    row('search', 'k', { field: 'any' }), row('new', 'n', { field: 'any' }),
    row('next', 'ArrowDown', { alt: true, repeat: true }), row('prev', 'ArrowUp', { alt: true, repeat: true }),
    row('focus1', '1'), row('focus2', '2'), row('focus3', '3'), row('focus4', '4'),
    row('open', 'Enter', { field: 'none' }), row('close', 'w'), row('reply', 'r', { owner: 'quote.js' }),
    row('find', 'f', { field: 'any' }), row('settings', ',', { field: 'any' }), row('lock', 'l', { owner: 'main' }),
    row('send', 'Enter', { mod: false, repeat: true, owner: 'compose.js' }), row('newline', 'Enter', { mod: false, shift: true, repeat: true, owner: 'compose.js' }),
    row('edit', 'ArrowUp', { mod: false, repeat: true, owner: 'compose.js' })]);
  const byId = Object.fromEntries(table.map((r) => [r.id, r]));
  const lettered = (k) => /^[a-z]$/.test(k);
  /** Whether the event's key is the row's key: a Latin letter by event.key (so Dvorak's Ctrl+V is never K), any other layout by event.code. */
  const keyIs = (r, e) => {
    const key = String(e.key ?? ''), low = key.toLowerCase(), code = String(e.code ?? '');
    if (/^[1-4]$/.test(r.key)) return code !== '' ? code === `Digit${r.key}` : key === r.key; // digit row, so AZERTY works
    if (r.key === ',') return key === ',' || code === 'Comma';
    if (lettered(r.key)) return lettered(low) ? low === r.key : code === `Key${r.key.toUpperCase()}`;
    return key === r.key;
  };
  const matches = (r, e) => {
    const meta = e.metaKey === true, ctrl = e.ctrlKey === true, alt = e.altKey === true, shift = e.shiftKey === true;
    if (shift !== r.shift || alt !== r.alt) return false;
    if (r.mod) { if (!(mac ? meta && !ctrl : ctrl && !meta)) return false; } else if (meta || ctrl) return false;
    return keyIs(r, e);
  };
  const match = (event) => table.find((r) => matches(r, event))?.id ?? null;

  const visible = (node) => { for (let n = node; n; n = n.parentNode) if (n.hidden === true) return false; return node != null; };
  // Every role=dialog / alertdialog / menu of index.html plus the two toolbars and the member menu groups-members.js builds.
  const covers = ['picker', 'requests', 'group-create', 'pin-replace', 'reaction-picker', 'reaction-bar', 'viewer', 'view-once', 'nickname-sheet', 'unlink-dialog',
    'folder-delete-confirm', 'chat-delete-confirm', 'report-confirm', 'message-delete-confirm', 'block-confirm', 'group-leave-confirm', 'group-disband-confirm',
    'group-invite-confirm', 'group-join-dialog', 'group-add-dialog', 'story-discard', 'story-list-new', 'story-compose', 'app-lock', 'row-menu', 'folder-menu',
    'message-menu', 'quote-menu', 'timer-menu', 'mute-menu', 'story-menu', 'member-menu'];
  let composing = false;
  document.addEventListener('compositionstart', () => { composing = true; }, true);
  document.addEventListener('compositionend', () => { composing = false; }, true);
  const textField = (t) => t != null && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable === true || t.contentEditable === 'true');
  /** The ONE gate: whether chord `id` may act on `event` now. */
  const allowed = (event, id) => {
    const r = byId[id];
    if (!r || !event || event.isTrusted !== true) return false;
    if (composing || event.isComposing === true || event.keyCode === 229) return false;
    if (event.repeat === true && !r.repeat) return false;
    if (document.body.dataset.view !== 'workspace' || document.documentElement.dataset.appLock === 'locked') return false;
    if (covers.some((cover) => visible(by(cover)))) return false;
    if (!textField(event.target)) return true;
    if (r.field === 'any') return true;
    return r.field === 'composer' && event.target.id === 'composer-field';
  };
  const label = (id) => { const r = byId[id]; return r ? (mac ? r.mac : r.other) : ''; };
  // aria-keyshortcuts names: "Meta+K", "Control+Alt+ArrowDown".
  const aria = (id) => { const r = byId[id]; return r ? [r.mod ? (mac ? 'Meta' : 'Control') : '', r.alt ? 'Alt' : '', r.shift ? 'Shift' : '', r.key.length === 1 ? r.key.toUpperCase() : r.key].filter((p) => p !== '').join('+') : ''; };
  Object.defineProperty(window, 'msgrShortcuts', { value: Object.freeze({ table, covers: Object.freeze(covers.slice()), platform: () => (mac ? 'mac' : 'other'), match, allowed, label, aria }) });

  const workspace = by('workspace'), rows = by('chat-rows');
  let acted = 0;
  const signal = (id, outcome) => { if (workspace) { workspace.dataset.shortcut = `${id}:${outcome}`; workspace.dataset.shortcuts = String(++acted); } };
  const visibleRows = () => (rows ? Array.from(rows.children).filter((r) => r.hidden !== true) : []);
  const rowOf = (node) => { for (let n = node; n && n !== rows; n = n.parentNode) if (n.parentNode === rows) return n; return null; };
  const field = () => by('composer-field');
  const ask = (detail) => { const columns = by('columns'); if (columns) columns.dispatchEvent(new CustomEvent('msgr:column', { detail })); return detail.outcome ?? 'none'; };
  const step = (dir) => {
    const list = visibleRows(), at = list.findIndex((r) => r.getAttribute('aria-selected') === 'true');
    const next = list[at < 0 ? (dir > 0 ? 0 : list.length - 1) : at + dir];
    if (!next) return 'none';
    const inComposer = document.activeElement === field();
    next.click();
    (inComposer ? field() : next)?.focus();
    return 'moved';
  };
  const act = (id) => {
    const columnRef = () => { const focus = rowOf(document.activeElement); return (focus ?? visibleRows().find((r) => r.getAttribute('aria-selected') === 'true'))?.dataset.ref ?? ''; };
    if (id === 'search') { const f = by('search-field'); if (!f) return 'none'; f.focus(); return 'focused'; }
    if (id === 'new') { const n = by('new-message'); if (!n || n.disabled) return 'none'; n.click(); return 'opened'; }
    if (id === 'next' || id === 'prev') return step(id === 'next' ? 1 : -1);
    if (id.startsWith('focus')) return ask({ action: 'focus', index: Number(id.slice(5)) - 1, outcome: 'none' });
    if (id === 'open') return ask({ action: 'open', ref: columnRef(), outcome: 'none' });
    if (id === 'close') return ask({ action: 'close', outcome: 'none' });
    if (id === 'find') {
      const bar = by('chat-search');
      if (!bar) return 'none';
      const was = bar.hidden;
      if (was) by('conversation-search')?.click(); else by('chat-search-field')?.focus();
      return bar.hidden ? 'none' : was ? 'opened' : 'focused';
    }
    if (id === 'settings') { const s = by('rail-settings'); if (!s) return 'none'; s.click(); return document.body.dataset.view === 'settings' ? 'opened' : 'none'; }
    return 'none';
  };
  const owned = new Set(table.filter((r) => r.owner === 'shortcuts.js').map((r) => r.id));
  document.addEventListener('keydown', (event) => {
    const id = match(event);
    if (id === null || !owned.has(id) || !allowed(event, id)) return;
    const outcome = act(id);
    if (outcome === 'none') return;
    if (['focused', 'opened', 'closed'].includes(outcome) && (id.startsWith('focus') || id === 'open' || id === 'close')) field()?.focus();
    event.preventDefault();
    signal(id, outcome);
  });
  // The visible hints: aria-keyshortcuts per platform and the search field's kbd (the design shows 'Ctrl K'; no macOS artboard).
  for (const [node, id] of [[by('search-field'), 'search'], [by('new-message'), 'new'], [by('conversation-search'), 'find'], [by('rail-settings'), 'settings'], [by('column-close'), 'close']]) {
    if (node) node.setAttribute('aria-keyshortcuts', aria(id));
  }
  const kbd = Array.from(by('search-field')?.parentNode?.children ?? []).find((c) => c.tagName === 'KBD');
  if (kbd) kbd.textContent = label('search').replace('+', ' ');
})();
