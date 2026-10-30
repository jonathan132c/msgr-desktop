'use strict';
// Delivery status (MSGR-12.12-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority is the
// frozen window.msgr.invoke bridge over delivery.status (read-only: the connection state and how many queued sends are
// pending or parked; it carries no message, recipient or key, so a row shows only its delivery state). While this computer
// is linked the region shows the connection line and one row per queued send: "Pending" until the server accepted it,
// "Not sent" when the server refused the device list. Text is written with textContent and rows are rebuilt only when a
// count changes, so a poll does not re-announce the same text in the live region. data-state is written last, once per
// answer (the test loader's signal).
// Update prompt (MSGR-16.13-DESKTOP): while delivery is `incompatible` (the server's 426: this protocol is too old) the
// region also reads the reviewed MSGR-16.17 update.status and shows an actionable prompt. The main process already started
// the signature-verified update check when the incompatibility landed; a version and release notes appear only for its
// verified offer (ready/installing), and Install asks update.install to hand that verified artifact to the OS installer.
// The server's update destination is unauthenticated advice and never reaches this script.
(() => {
  const region = document.getElementById('delivery');
  if (!region) return;
  const by = (id) => document.getElementById(id);
  const status = by('delivery-status'), list = by('delivery-pending');
  const prompt = by('delivery-update'), promptText = by('delivery-update-text'), promptVersion = by('delivery-update-version');
  const promptNotes = by('delivery-update-notes'), install = by('delivery-update-install');
  const copy = {
    online: 'Connected. Messages arrive while this app is running.',
    offline: 'Offline. Messages you send wait on this computer and go out when it reconnects.',
    incompatible: 'This version of the app can no longer send or receive messages. Update it to continue.',
  };
  const prompts = {
    unconfigured: 'Automatic updates are not configured for this build. Install the latest version of Messenger Desktop to continue messaging.',
    idle: 'Checking for an update.', checking: 'Checking for an update.', downloading: 'Downloading the update.',
    current: 'No newer version has been released yet. Messaging stays paused until one is.',
    ready: 'An update is ready. Install it to continue messaging.',
    installing: 'The installer has been opened. Messaging resumes after the update.',
    failed: 'The update did not complete. The current version is unchanged.', unavailable: 'Update status is unavailable.',
  };
  const reasons = { download: 'The download failed.', verification: 'The update failed signature verification.',
    rollback: 'The offered version is older than the installed version.', install: 'The installer could not be opened.' };
  const count = (n) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(500, Math.round(n))) : 0);
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  let shownPending = -1, shownParked = -1;
  const rows = (pending, parked) => {
    if (pending === shownPending && parked === shownParked) return;
    shownPending = pending; shownParked = parked;
    const items = [];
    for (let i = 0; i < pending + parked; i++) {
      const item = document.createElement('li');
      item.className = 'devices-item';
      item.textContent = i < pending ? 'Pending' : 'Not sent';
      items.push(item);
    }
    list.replaceChildren(...items);
  };
  // `u` is the update.status answer while incompatible, else null (no prompt).
  const renderPrompt = (u) => {
    const offered = u !== null && (u.state === 'ready' || u.state === 'installing') && typeof u.offeredVersion === 'string' && u.offeredVersion !== '';
    prompt.hidden = u === null;
    write(promptText, u === null ? '' : [prompts[u.state] ?? prompts.unavailable, reasons[u.reason] ?? ''].filter(Boolean).join(' '));
    write(promptVersion, offered ? `Version ${u.offeredVersion}` : '');
    write(promptNotes, offered && typeof u.notes === 'string' ? u.notes : '');
    install.hidden = u === null || u.state !== 'ready';
  };
  const render = (s, u) => {
    const shown = s.state === 'online' || s.state === 'offline' || s.state === 'incompatible';
    region.hidden = !shown;
    write(status, shown ? copy[s.state] : '');
    rows(shown ? count(s.pending) : 0, shown ? count(s.parked) : 0);
    renderPrompt(s.state === 'incompatible' ? u : null);
    region.dataset.state = s.state;
  };
  const bridge = window.msgr;
  if (!bridge) { render({ state: 'unavailable', pending: 0, parked: 0 }, null); return; }
  // The main process does not push. One timer at a time, re-armed after each answer: every second while not linked, with
  // sends queued (so a flush shows promptly) or while an update check runs, every five seconds otherwise. A failed answer
  // hides the region but keeps polling at the slow interval, so one transient failure never hides queued sends until a reload.
  let timer = null, update = null;
  const unavailable = { state: 'unavailable', pending: 0, parked: 0 };
  const noUpdate = { state: 'unavailable', reason: '', offeredVersion: '', notes: '' };
  const updateBusy = new Set(['idle', 'checking', 'downloading']);
  const refresh = () => bridge.invoke('delivery.status', {}).then(async (s) => {
    update = s.state === 'incompatible' ? await bridge.invoke('update.status', {}).catch(() => noUpdate) : null;
    render(s, update); return s;
  }, () => { update = null; render(unavailable, null); return unavailable; });
  const schedule = (s) => {
    if (timer !== null) return;
    const busy = s.state === 'unlinked' || count(s.pending) > 0 || (update !== null && updateBusy.has(update.state));
    timer = setTimeout(() => { timer = null; void refresh().then(schedule); }, busy ? 1000 : 5000);
  };
  install.addEventListener('click', () => {
    install.disabled = true;
    bridge.invoke('update.install', {}).catch(() => null).then(() => refresh()).then(schedule)
      .finally(() => { install.disabled = false; });
  });
  void refresh().then(schedule);
})();
