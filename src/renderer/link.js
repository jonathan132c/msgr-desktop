'use strict';
// Link screen (MSGR-12.6-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority is the
// frozen window.msgr.invoke bridge over the reviewed link.status and link.newCode capabilities: it reads a state, a
// reason code and the QR module matrix (public: the provisioning address and the ephemeral PUBLIC key), paints the
// matrix on a canvas and offers "Show a new code". It has no input field: nothing secret is ever typed here, and no
// secret ever reaches the renderer. Text is written with textContent, never as HTML.
(() => {
  const region = document.getElementById('link');
  if (!region) return;
  const canvas = document.getElementById('link-qr-code'), placeholder = document.getElementById('link-qr-placeholder');
  const status = document.getElementById('link-status'), button = document.getElementById('link-new-code');
  const messages = { unconfigured: 'Linking is not configured for this build.', connecting: 'Getting a code',
    waiting: 'Waiting for your phone', linking: 'Linking this computer',
    'ready-for-initial-sync': 'Linked. Getting your chats ready.', unavailable: 'Linking is unavailable.' };
  const reasons = { 'device-limit': 'This account already has 5 linked devices',
    expired: 'This code expired. Show a new code.', replayed: 'This code was already used. Show a new code.',
    'invalid-envelope': 'That link could not be verified. Show a new code.',
    'account-mismatch': 'That link was for another account. Show a new code.',
    network: 'Could not reach the server. Show a new code.', server: 'Linking did not finish. Show a new code.',
    store: 'Secure storage on this computer is unavailable.',
    'store-unavailable': 'Secure storage on this computer is unavailable.', 'already-linked': 'This computer is already linked.' };
  const paint = (qr) => {
    const rows = qr === '' ? [] : qr.split('/');
    canvas.hidden = rows.length === 0; placeholder.hidden = rows.length > 0;
    if (rows.length === 0) return;
    const quiet = 4, size = rows.length + quiet * 2, scale = 8, css = getComputedStyle(document.documentElement);
    canvas.width = size * scale; canvas.height = size * scale;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = css.getPropertyValue('--link-qr-light').trim(); ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = css.getPropertyValue('--link-qr-dark').trim();
    rows.forEach((row, y) => { for (let x = 0; x < row.length; x++) if (row[x] === '1') ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale); });
  };
  const render = (s) => {
    status.textContent = s.state === 'failed' ? (reasons[s.reason] ?? messages.unavailable) : (messages[s.state] ?? messages.unavailable);
    paint(s.state === 'waiting' ? s.qr : '');
    // MSGR-11.59-DESKTOP: not for failed/store-unavailable. A store that refused to open (main.ts staticLinkFlow) makes
    // link.newCode a no-op, so the button would be visible yet inert. The live flow's failed record commit (failed/store)
    // keeps it: there link.newCode issues a fresh code, the only retry short of a relaunch.
    button.hidden = !(s.state === 'waiting' || (s.state === 'failed' && s.reason !== 'store-unavailable') || s.state === 'connecting');
    button.disabled = s.state === 'connecting';
    region.dataset.state = s.state; region.dataset.reason = s.reason ?? '';
  };
  const unavailable = () => render({ state: 'unavailable', reason: '', qr: '' });
  const bridge = window.msgr;
  if (!bridge) { unavailable(); return; }
  // The main process does not push, so the screen polls link.status while a code is pending, and stops once final.
  const final = new Set(['unconfigured', 'ready-for-initial-sync', 'unavailable', 'failed']);
  let timer = null;
  const refresh = () => bridge.invoke('link.status', {}).then((s) => { render(s); return s.state; }, () => { unavailable(); return 'unavailable'; });
  const schedule = (state) => {
    if (timer !== null || final.has(state)) return;
    timer = setTimeout(() => { timer = null; void refresh().then(schedule); }, 1000);
  };
  button.addEventListener('click', () => {
    button.disabled = true;
    bridge.invoke('link.newCode', {}).then((s) => { render(s); return s.state; }, () => { unavailable(); return 'unavailable'; }).then(schedule);
  });
  void refresh().then(schedule);
})();
