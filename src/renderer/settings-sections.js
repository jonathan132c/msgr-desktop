'use strict';
// Settings > Appearance and Privacy (MSGR-16.12-DESKTOP) and Secure backups (MSGR-16.9-DESKTOP). A classic deferred script wrapped so it adds no global; text is written
// with textContent only and every action fires only on a trusted event (event.isTrusted).
//   - #appearance: Match system / Light / Dark (DesktopSettings.dc.html's radiogroup). The choice is the SAME renderer-local
//     html[data-theme] override the rail's theme toggle (ui.js) writes; this script holds no capability and stores nothing
//     (MSGR-16.5-DESKTOP: appearance.js saves a trusted choice on this computer and restores it); Match system removes the override. A rail toggle moves the checked card too (an observer on html[data-theme]); a choice here relabels the
//     rail toggle as ui.js would. Arrow keys move and choose within the group (one tab stop, roving tabindex).
//   - #privacy: READ-ONLY. The phone's synced Read receipts / link previews switches from the existing sync.status, shown once
//     the initial state applied (data-state="ready"); without the bridge, a refused call or before the state applied it says
//     unavailable (data-state="unavailable"). No capability changes a privacy setting from this computer, so there is no switch.
//     Read at load and each time Settings opens.
//   - #backups (MSGR-16.9-DESKTOP): READ-ONLY. The phone-synced Status, Plan and Last backup from backups.status, every word the
//     main process's (backups.ts); the section's data-state is the answer's ready | stale | unavailable and #backups-state carries
//     data-backup (the phone's state) so only a ready On is drawn in the accent. Without the bridge or on a refused call it says
//     unavailable, never a guessed success. There is no control: nothing here asks for anything but the status. Read at load and
//     each time Settings opens.
// Notifications and Calls need no script: their markup is the honest unavailable state, with no control.
(() => {
  const backups = document.getElementById('backups');
  if (!backups) return;
  const ids = { status: 'backups-state', plan: 'backups-plan', lastBackup: 'backups-last', note: 'backups-status' };
  const fields = Object.keys(ids);
  // The unavailable words are the shipped markup's own initial text (the renderer holds no copy of its own).
  const missing = { state: 'unavailable', backup: '' };
  for (const field of fields) missing[field] = document.getElementById(ids[field]).textContent;
  const render = (answer) => {
    backups.dataset.state = answer.state;
    document.getElementById(ids.status).dataset.backup = answer.backup;
    for (const field of fields) {
      const node = document.getElementById(ids[field]);
      if (node.textContent !== answer[field]) node.textContent = answer[field];
    }
  };
  const bridge = window.msgr;
  if (!bridge) { render(missing); return; }
  const read = () => bridge.invoke('backups.status', {}).then(render, () => render(missing));
  new MutationObserver(() => { if (document.body.dataset.view === 'settings') void read(); }).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  void read();
})();
(() => {
  const by = (id) => document.getElementById(id);
  const body = document.body, root = document.documentElement;
  const options = by('appearance-options');
  if (options) {
    const choices = Array.from(options.children).filter((node) => node.dataset && node.dataset.themeChoice);
    const rail = by('rail-theme');
    const light = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: light)') : null;
    const current = () => root.dataset.theme === 'light' || root.dataset.theme === 'dark' ? root.dataset.theme : 'system';
    const paint = () => {
      for (const choice of choices) {
        const on = choice.dataset.themeChoice === current();
        choice.setAttribute('aria-checked', String(on)); choice.setAttribute('tabindex', on ? '0' : '-1');
      }
    };
    const pick = (choice) => {
      const mode = choice.dataset.themeChoice;
      if (mode === 'system') delete root.dataset.theme; else root.dataset.theme = mode;
      const effective = root.dataset.theme || (light && light.matches ? 'light' : 'dark');
      if (rail) rail.setAttribute('aria-label', effective === 'light' ? 'Switch to dark mode' : 'Switch to light mode');
      paint();
    };
    choices.forEach((choice, index) => {
      choice.addEventListener('click', (event) => { if (event.isTrusted) pick(choice); });
      choice.addEventListener('keydown', (event) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (step === undefined || !event.isTrusted) return;
        event.preventDefault();
        const next = choices[(index + step + choices.length) % choices.length];
        pick(next); next.focus();
      });
    });
    new MutationObserver(paint).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    paint();
  }

  const privacy = by('privacy');
  if (privacy) {
    const receipts = by('privacy-receipts'), previews = by('privacy-previews'), status = by('privacy-status');
    const write = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    const render = (state, values) => {
      privacy.dataset.state = state;
      write(receipts, values ? (values.readReceipts ? 'On' : 'Off') : 'Unavailable');
      write(previews, values ? (values.linkPreviews ? 'On' : 'Off') : 'Unavailable');
      receipts.dataset.on = String(Boolean(values && values.readReceipts)); previews.dataset.on = String(Boolean(values && values.linkPreviews));
      write(status, values ? 'Synced from your phone. Change them there.' : 'Privacy settings are unavailable on this computer right now.');
    };
    const bridge = window.msgr;
    if (!bridge) { render('unavailable', null); return; }
    const read = () => bridge.invoke('sync.status', {})
      .then((s) => (s.state === 'applied' ? render('ready', s) : render('unavailable', null)), () => render('unavailable', null));
    new MutationObserver(() => { if (body.dataset.view === 'settings') void read(); }).observe(body, { attributes: true, attributeFilter: ['data-view'] });
    void read();
  }
})();
