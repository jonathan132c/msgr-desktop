'use strict';
// Appearance per device (MSGR-16.5-DESKTOP). A classic deferred script wrapped so it adds no global; the ONLY appearance holder of
// the bridge (ui.js and settings-sections.js stay authority-free). The theme itself is the generated tokens.css's: with no
// html[data-theme] the OS decides (@media (prefers-color-scheme), so System follows OS changes by itself), while an explicit
// html[data-theme] light | dark outranks the media query (so an OS change does nothing then). The main process sets the
// session's nativeTheme from the stored mode before the window opens, so the first paint already follows it. This script only
// makes the choice survive a relaunch and reach every window:
//   - at load ONE appearance.status: 'light' / 'dark' set html[data-theme], 'system' leaves (removes) it, so a fresh install
//     (nothing stored) follows the OS; ui.js relabels the rail toggle on the change (the label's one owner);
//   - a TRUSTED click on the rail's theme toggle (#rail-theme, ui.js) or a Settings choice, or an arrow key handled by the radiogroup (#appearance-options,
//     settings-sections.js) that changed the effective mode sends ONE appearance.set with it (heard on <html> as the event
//     bubbles, after their own handlers ran); one in flight at a time, a change meanwhile sent once it settles. Script-made
//     events persist nothing, and a mode this script applied itself is never echoed back as a write;
//   - while Settings is the view (body[data-view="settings"], as username.js) and the page is visible it reads
//     appearance.status again at once on opening Settings and then every 3 s, and applies a stored mode that MOVED since its
//     last read (another window's choice), so every window repaints over the same shared tokens. Outside Settings it asks
//     nothing after the load read. An answer asked before a write of this window began is dropped, as is any read while that
//     write is in flight.
// #appearance-status confirms a save only after saved:true; a refusal or rejection keeps the session theme and says it is unsaved.
// Outside Settings (#appearance hidden: a rail toggle in the workspace) an unsaved answer is also SHOWN in #appearance-note (the
// Undo toast's card) and said once in #appearance-live, until the next answer or opening Settings, whose own line then says it.
// The record is this computer's only (appearance.ts): never synced, never in renderer storage. Nothing is logged.
(() => {
  const bridge = window.msgr;
  if (!bridge) return;
  const root = document.documentElement, body = document.body;
  const rail = document.getElementById('rail-theme'), options = document.getElementById('appearance-options');
  const section = document.getElementById('appearance'), status = document.getElementById('appearance-status');
  const note = document.getElementById('appearance-note'), live = document.getElementById('appearance-live');
  const copy = { idle: status ? status.textContent : '', saving: 'Saving on this computer…',
    saved: 'Saved on this computer: the app opens with your choice after a restart.',
    unsaved: 'Not saved. Your theme choice applies only for this session. Choose a theme again to retry.' };
  const settings = () => body.dataset.view === 'settings';
  const hideNote = () => { if (note) { note.hidden = true; note.textContent = ''; } if (live) live.textContent = ''; };
  const report = (state) => {
    if (status) { status.dataset.state = state; status.textContent = copy[state]; }
    if (state !== 'unsaved' || (section && !section.hidden)) { hideNote(); return; }
    if (note) { note.textContent = copy.unsaved; note.hidden = false; }
    if (live) live.textContent = copy.unsaved;
  };
  const modes = ['system', 'light', 'dark'];
  const current = () => (root.dataset.theme === 'light' || root.dataset.theme === 'dark' ? root.dataset.theme : 'system');
  let stored = null, inflight = false, again = false, epoch = 0, touched = false;
  const apply = (mode) => {
    if (mode === 'light' || mode === 'dark') root.dataset.theme = mode; else if (root.dataset.theme !== undefined) delete root.dataset.theme;
  };
  const save = () => {
    if (inflight) { again = true; report('saving'); return; }
    const mode = current();
    if (mode === stored) { if (status && status.dataset.state !== 'saved') report('idle'); return; }
    inflight = true; epoch += 1;
    report('saving');
    bridge.invoke('appearance.set', { mode })
      .then((answer) => {
        const saved = answer && answer.saved === true;
        if (saved) stored = mode;
        if (current() === mode) report(saved ? 'saved' : 'unsaved');
      }, () => { if (current() === mode) report('unsaved'); })
      .then(() => { inflight = false; if (again) { again = false; save(); } });
  };
  const read = () => {
    if (inflight) return Promise.resolve();
    const asked = epoch;
    return bridge.invoke('appearance.status', {}).then((answer) => {
      const mode = answer && modes.includes(answer.mode) ? answer.mode : null;
      if (mode === null || asked !== epoch || inflight) return;
      // If the first save failed, learn the stored baseline without replacing this session's choice or retrying it.
      if (stored === null && touched) { stored = mode; return; }
      if (mode === stored) return;
      stored = mode;
      apply(mode);
      report('idle');
    }, () => undefined);
  };
  const chose = (event) => {
    if (!event.isTrusted || !event.target) return;
    const inside = (node) => node !== null && typeof node.contains === 'function' && node.contains(event.target);
    const choice = options && Array.from(options.children).some((node) => modes.includes(node.dataset.themeChoice) && inside(node));
    // Only the radio handler's arrow keys select on keydown. Tab/Shift merely navigate; Enter/Space on a button
    // activate through the browser's later click (including on the rail), after the theme actually changes.
    if (event.type === 'keydown') {
      if (!choice || !event.defaultPrevented || !['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(event.key)) return;
    } else if (!choice && !inside(rail)) return;
    touched = true;
    // Input need not wait for the first read (which may fail or be delayed). epoch drops its stale answer.
    save();
  };
  root.addEventListener('click', chose);
  root.addEventListener('keydown', chose);
  // Opening Settings re-reads at once (and its own status line takes over from the workspace card).
  if (typeof MutationObserver === 'function') {
    new MutationObserver(() => { if (settings()) { hideNote(); if (!document.hidden) void read(); } }).observe(body, { attributes: true, attributeFilter: ['data-view'] });
  }
  const tick = () => {
    const next = () => { setTimeout(tick, 3000); };
    if (document.hidden || !settings()) { next(); return; }
    void read().then(next, next);
  };
  void read().then(() => { setTimeout(tick, 3000); });
})();
