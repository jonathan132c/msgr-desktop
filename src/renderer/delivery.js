'use strict';
// Delivery status (MSGR-12.12-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority is the
// frozen window.msgr.invoke bridge over delivery.status (read-only: the connection state and how many queued sends are
// pending or parked; it carries no message, recipient or key, so a row shows only its delivery state). While this computer
// is linked the region shows the connection line and one row per queued send: "Pending" until the server accepted it,
// "Not sent" when the server refused the device list. Text is written with textContent and rows are rebuilt only when a
// count (or the row label) changes, so a poll does not re-announce the same text in the live region. data-state is
// written last, once per answer (the test loader's signal; `stale` for a failed answer that kept the last-known rows).
// MSGR-11.66-DESKTOP: while incompatible a queued send reads "Waiting for update", not "Pending"; past 500 rows of a
// kind one summary row states the exact totals.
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
  // The failure reasons, the verified-offer predicate and the Install rule are update-offer.js's, the ones update.js
  // uses (MSGR-11.67-DESKTOP); only the prompt copy above is this region's own.
  const offer = window.msgrUpdateOffer;
  // MSGR-11.66-DESKTOP: at most `cap` rows of each kind are built, but the memo and the copy use the UNCAPPED totals
  // delivery.status answers, so a longer queue is never shown as complete: one last row states the exact totals.
  const cap = 500;
  const total = (n) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0);
  const count = (n) => Math.min(cap, total(n));
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const staleCopy = 'Delivery status is unavailable right now. The queued messages below may be out of date.';
  let shownRows = '';
  const rows = (pending, parked, state) => {
    // While incompatible nothing can go out, so a queued send says so instead of the ordinary "Pending".
    const queued = state === 'incompatible' ? 'Waiting for update' : 'Pending';
    const key = `${queued} ${pending} ${parked}`;
    if (key === shownRows) return;
    shownRows = key;
    const items = [];
    const add = (text) => { const item = document.createElement('li'); item.className = 'devices-item'; item.textContent = text; items.push(item); };
    const p = Math.min(cap, pending), q = Math.min(cap, parked);
    for (let i = 0; i < p; i++) add(queued);
    for (let i = 0; i < q; i++) add('Not sent');
    if (p + q < pending + parked) add(`Showing ${p + q} of ${pending + parked} queued messages: ${pending} pending, ${parked} not sent.`);
    list.replaceChildren(...items);
  };
  // `u` is the update.status answer while incompatible, else null (no prompt).
  const renderPrompt = (u) => {
    prompt.hidden = u === null;
    write(promptText, u === null ? '' : offer.line(prompts, u));
    write(promptVersion, offer.version(u));
    write(promptNotes, offer.notes(u));
    install.hidden = !offer.installable(u);
  };
  const render = (s, u) => {
    const shown = s.state === 'online' || s.state === 'offline' || s.state === 'incompatible';
    region.hidden = !shown;
    write(status, shown ? copy[s.state] : '');
    rows(shown ? total(s.pending) : 0, shown ? total(s.parked) : 0, s.state);
    renderPrompt(s.state === 'incompatible' ? u : null);
    loaded = shown;
    region.dataset.state = s.state;
  };
  // MSGR-11.66-DESKTOP: a failed answer after a shown one keeps the region, its last-known rows and prompt, and says the
  // status is stale in the polite status line; the next successful answer renders normally.
  let loaded = false;
  const stale = () => { write(status, staleCopy); region.dataset.state = 'stale'; };
  const bridge = window.msgr;
  if (!bridge) { render({ state: 'unavailable', pending: 0, parked: 0 }, null); return; }
  // The main process does not push. One timer at a time, re-armed after each answer: every second while not linked, with
  // sends queued (so a flush shows promptly) or while an update check runs, every five seconds otherwise. A failed answer
  // keeps polling at the slow interval; before any shown answer it keeps the region hidden, after one it keeps the
  // last-known rows visible as stale (MSGR-11.66-DESKTOP), so a transient failure never hides queued sends.
  let timer = null, update = null;
  const unavailable = { state: 'unavailable', pending: 0, parked: 0 };
  const noUpdate = { state: 'unavailable', reason: '', offeredVersion: '', notes: '' };
  const updateBusy = new Set(['idle', 'checking', 'downloading']);
  const refresh = () => bridge.invoke('delivery.status', {}).then(async (s) => {
    update = s.state === 'incompatible' ? await bridge.invoke('update.status', {}).catch(() => noUpdate) : null;
    render(s, update); return s;
  }, () => { update = null; if (loaded) stale(); else render(unavailable, null); return unavailable; });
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
