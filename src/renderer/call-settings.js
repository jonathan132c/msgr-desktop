'use strict';
// Settings > Calls (MSGR-15.14-DESKTOP). A classic deferred script wrapped so it adds no global; the ONLY holder of the calls.* bridge.
// It shows three rows (Microphone, Speaker, Camera). Nothing is listed until the user presses a row's Choose button: a TRUSTED click
// sends calls.allow (the in-context permission ask, answered by main), then reads calls.devices / calls.device and opens the row's
// labelled <select> (System default first, then the devices listed now). A TRUSTED change on a select sends calls.choose with exactly
// the option the user picked; this script never picks an option itself, never re-sends a choice, and holds no device ID (refs are
// opaque per-launch handles; main owns every sentence it shows). #calls-status (role=status, aria-live=polite) carries main's one
// notice (a denied permission, an unplugged device and what call devices do then) and is rewritten only when that text changes, so
// each change is announced once. A chosen microphone or camera that is gone reads "unavailable" (a disabled option): the call falls
// back to OFF in main, never to another capture device. Showing the section (or the page) reads the view once; while a picker is open
// and the section shown and the page visible, a long-poll on calls.devices' revision follows device changes (it stops when the last
// picker closes, Settings is not the view or the page is hidden, so the listing hosts close after main's idle time). While every picker
// is closed the section's data-state and notice refresh on show and Choose, not live. Nothing is logged.
(() => {
  const bridge = window.msgr, section = document.getElementById('calls'), status = document.getElementById('calls-status');
  if (!bridge || !section || !status) return;
  const kinds = ['microphone', 'speaker', 'camera'];
  const rows = Object.fromEntries(kinds.map((kind) => [kind, { button: document.getElementById(`calls-${kind}-choose`), select: document.getElementById(`calls-${kind}-device`),
    open: false, ticket: 0, pending: false }]));
  if (kinds.some((kind) => !rows[kind].button || !rows[kind].select)) return;
  const title = (kind) => kind.charAt(0).toUpperCase() + kind.slice(1);
  let current = { revision: -1 }, watching = false;
  const invoke = (channel, payload) => bridge.invoke(`calls.${channel}`, payload).catch(() => null);
  const stateOf = (view, kind) => view[`${kind}State`];
  const aggregate = (view) => {
    const states = kinds.map((kind) => stateOf(view, kind));
    for (const word of ['protected', 'denied', 'unavailable']) if (states.includes(word)) return word;
    return states.every((state) => state === 'unasked') ? 'unasked' : 'ready';
  };
  /** Closes a row's picker; focus inside it returns to the row's Choose button (never to <body>). */
  const close = (kind) => {
    const row = rows[kind], focused = document.activeElement === row.select;
    row.ticket++; row.open = false; row.select.hidden = true; row.select.textContent = ''; row.button.setAttribute('aria-expanded', 'false');
    if (focused) row.button.focus();
  };
  const option = (value, label, disabled = false) => {
    const node = document.createElement('option'); node.value = value; node.textContent = label; node.disabled = disabled; return node;
  };
  /** Rebuilds a shown row's options from what main lists NOW. A stale answer (a newer fill, a closed row) is dropped. */
  const fill = async (kind, view) => {
    const row = rows[kind], ticket = ++row.ticket, count = view[`${kind}s`], selected = view[kind];
    // MSGR-11.257-DESKTOP nit 2: the rows are read in parallel (count is at most 32, bounded by the dispatcher), so a fill costs one
    // IPC round trip of latency, not one per device. "Refill only when the list changed, not on every revision" is declined: the view
    // carries counts and a selected index only, so a same-count device swap moves just the revision, and skipping the refill would show
    // stale labels. The cost per revision is one parallel batch.
    const answers = await Promise.all(Array.from({ length: count }, (_, index) => invoke('device', { kind, index })));
    if (ticket !== row.ticket || !row.open) return false;
    const entries = answers.filter((entry) => entry && entry.found === true);
    row.select.textContent = '';
    row.select.append(option('', 'System default'));
    entries.forEach((entry, index) => row.select.append(option(entry.ref, entry.label || `${title(kind)} ${index + 1}`)));
    const chosen = entries.find((entry) => entry.selected);
    if (selected === -2) row.select.append(option('unavailable', `${title(kind)} unavailable`, true));
    row.select.value = chosen ? chosen.ref : selected === -2 ? 'unavailable' : '';
    return true;
  };
  const paint = (view) => {
    section.dataset.state = aggregate(view);
    if (status.textContent !== view.notice) status.textContent = view.notice;
    for (const kind of kinds) {
      const row = rows[kind];
      if (row.open && stateOf(view, kind) !== 'ready') close(kind);
      else if (row.open) void fill(kind, view);
    }
  };
  const apply = (view) => {
    if (!view || typeof view.revision !== 'number' || view.revision < current.revision) return;
    const moved = view.revision !== current.revision;
    current = view;
    if (moved) paint(view);
  };
  // MSGR-11.257-DESKTOP nit 3: the long-poll runs only while a picker is open. Each calls.devices re-arms main's watcherIdleMs, so a poll
  // with every picker closed kept the listing hosts (and their devices) open for as long as Settings was shown; with none, the hosts close
  // 5 s after the last picker closes. Showing the section or the page does one read (refresh) instead. Consequence: data-state and the
  // notice follow main on show and on Choose, not live while every picker is closed.
  const refresh = async () => { if (!section.hidden && !document.hidden) apply(await invoke('devices', { revision: -1 })); };
  const follow = () => { void refresh(); void watch(); };
  const watch = async () => {
    if (watching) return;
    watching = true;
    try {
      while (!section.hidden && !document.hidden && kinds.some((kind) => rows[kind].open)) {
        const view = await invoke('devices', { revision: current.revision });
        if (!view) break;
        apply(view);
      }
    } finally { watching = false; }
  };
  for (const kind of kinds) {
    const row = rows[kind];
    row.button.addEventListener('click', async (event) => {
      if (!event.isTrusted) return;
      if (row.open) { close(kind); row.button.focus(); return; }
      // MSGR-11.257-DESKTOP nit 5: single-flight. A second press while the ask is pending is ignored (it used to bump the ticket, so the
      // first ask's answer was dropped and the picker never opened). aria-busy, not disabled: disabling the focused button drops focus to <body>.
      if (row.pending) return;
      row.pending = true; row.button.setAttribute('aria-busy', 'true');
      try {
        const ticket = ++row.ticket;
        const answer = await invoke('allow', { kind });
        const view = await invoke('devices', { revision: -1 });
        if (ticket !== row.ticket) return;
        apply(view);
        // MSGR-11.257-DESKTOP nit 4 declined: no message here. The renderer holds no copy (main's closed notice set owns every sentence), and
        // a bridge rejection reaches this point only as a deliberate refusal (no fresh trusted gesture, a non-current or unfocused window, a
        // refused shape): announcing it would be renderer-invented text about something the user did not do. A real denial or listing
        // failure arrives from main as the denied / unavailable notice. The row stays as it was: focus on the button, closed, ready for another press.
        if (!answer || answer.state !== 'ready' || !view || stateOf(view, kind) !== 'ready') return;
        row.open = true;
        await fill(kind, view); // a newer fill (the poll's) may take over the options; the row is still the user's to see
        if (!row.open) return;
        row.select.hidden = false; row.button.setAttribute('aria-expanded', 'true'); row.select.focus();
        void watch();
      } finally { row.pending = false; row.button.removeAttribute('aria-busy'); }
    });
    row.select.addEventListener('change', async (event) => {
      if (!event.isTrusted || row.select.hidden || row.select.value === 'unavailable') return;
      apply(await invoke('choose', { kind, ref: row.select.value }));
    });
    row.select.addEventListener('keydown', (event) => {
      if (event.isTrusted && event.key === 'Escape') { close(kind); row.button.focus(); }
    });
  }
  // Follow the section: shown (Settings is the view) and the page visible = one read, and a poll only while a picker is open; otherwise nothing is asked.
  if (typeof MutationObserver === 'function') new MutationObserver(() => { if (!section.hidden) follow(); }).observe(section, { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { for (const kind of kinds) if (rows[kind].open) close(kind); return; }
    follow();
  });
  if (!section.hidden) follow();
})();
