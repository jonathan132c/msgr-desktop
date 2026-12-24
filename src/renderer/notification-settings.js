'use strict';
// Settings > Notifications (MSGR-16.6-DESKTOP): what an OS notification of a new message shows on THIS computer. A classic deferred
// script wrapped so it adds no global; its ONLY authority is notifications.status / notifications.set over the frozen window.msgr.invoke
// bridge. The notification itself is made in the main process (no renderer notification permission); this script only shows and
// changes the content level, a closed list main owns. Every word shown (the three labels, the note) is main's closed copy, written
// with textContent only; this script holds none.
//   - at load, and again whenever Settings is opened, ONE notifications.status: `state` ready shows the radiogroup (#notifications-options,
//     the Privacy card's `timer-options privacy-options` vocabulary, role=radio buttons, the current level aria-checked, a roving
//     tabindex: ArrowUp / ArrowDown / ArrowLeft / ArrowRight / Home / End move focus, Space / Enter choose); `unavailable` hides it and
//     says main's note. A missing bridge or a refused / failed answer is `unavailable` too: it fails toward saying so, never toward a
//     control that does nothing.
//   - a TRUSTED click on a level sends ONE notifications.set {level}, then reads the status again, so what shows is what main kept.
//     A set main did not answer saved / unchanged (unavailable, refused, failed) then says the one fixed sentence `failedSave` in the
//     status line (the only words this script holds: notifications.set carries no note), until the next re-read.
// Named gap: the board's design (Desktop.dc.html) has no Notifications artboard; its only Notifications row is Group details >
// Mentions only (MSGR-16.7). Signal: #notifications data-state (ready | unavailable), then data-step (that state's number).
(() => {
  const by = (id) => document.getElementById(id);
  const bridge = window.msgr, section = by('notifications'), options = by('notifications-options'), status = by('notifications-status');
  if (!bridge || !section || !options || !status) return;
  const str = (v) => (typeof v === 'string' ? v : '');
  const unavailable = status.textContent, failedSave = 'Couldn\'t save this choice. It is unchanged.';
  let steps = 0, asks = 0, busy = false;
  const signal = (state) => { section.dataset.state = state; section.dataset.step = String(++steps); };
  const show = (s) => {
    const ready = s !== null && typeof s === 'object' && s.state === 'ready';
    if (!ready) {
      // MSGR-11.291-DESKTOP nit 7: emptying the group would drop a focused radio to <body>; focus goes to the status line (role=status) that now carries main's note.
      const had = Array.from(options.children).includes(document.activeElement);
      options.hidden = true; options.replaceChildren(); delete options.dataset.levels; status.textContent = s !== null && typeof s === 'object' && str(s.note) !== '' ? str(s.note) : unavailable;
      if (had) { status.tabIndex = -1; status.focus(); }
      signal('unavailable'); return;
    }
    const levels = str(s.levels).split(' '), words = str(s.labels).split('\n');
    if (options.dataset.levels !== str(s.levels)) {
      options.dataset.levels = str(s.levels);
      options.replaceChildren(...levels.map((value, i) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'timer-option'; b.setAttribute('role', 'radio'); b.tabIndex = -1; b.dataset.value = value; b.textContent = words[i] ?? value;
        return b;
      }));
    }
    const list = Array.from(options.children), active = list.find((b) => b === document.activeElement);
    for (const b of list) b.setAttribute('aria-checked', b.dataset.value === s.level ? 'true' : 'false');
    // Roving tabindex (privacy.js's pattern): ONE tab stop, the focused radio (MSGR-11.291-DESKTOP nit 6: after a mouse click that is the CLICKED one, so
    // the tab stop follows what the user chose, not the level checked before it), else the checked level, else the first; a re-read never moves focus.
    const on = active ?? list.find((b) => b.getAttribute('aria-checked') === 'true') ?? list[0];
    for (const b of list) b.tabIndex = b === on ? 0 : -1;
    options.hidden = false; status.textContent = str(s.note); signal('ready');
  };
  const refresh = async () => {
    const mine = ++asks;
    const s = await bridge.invoke('notifications.status', {}).catch(() => null);
    if (mine === asks) show(s);
  };
  options.addEventListener('click', async (event) => {
    const choice = event.target instanceof Element ? event.target.closest('[data-value]') : null;
    if (event.isTrusted !== true || choice === null || choice.parentNode !== options || busy) return;
    busy = true;
    try {
      const r = await bridge.invoke('notifications.set', { level: choice.dataset.value }).catch(() => null);
      await refresh();
      // A save main did not keep is said AFTER the re-read (which would clear it); a saved or unchanged one shows main's note.
      if (r === null || typeof r !== 'object' || (r.state !== 'saved' && r.state !== 'unchanged')) status.textContent = failedSave;
    } finally { busy = false; }
  });
  options.addEventListener('keydown', (event) => {
    const list = Array.from(options.children), at = list.indexOf(event.target);
    const move = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: list.length - 1 }[event.key];
    if (move === undefined || at < 0) return;
    event.preventDefault();
    const next = list[(move + list.length) % list.length];
    for (const b of list) b.tabIndex = b === next ? 0 : -1;
    next.focus();
  });
  // Opening Settings asks again (another window's choice, a store that opened since the load).
  if (typeof MutationObserver === 'function') new MutationObserver(() => { if (document.body.dataset.view === 'settings' && !document.hidden) void refresh(); }).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  void refresh();
})();
