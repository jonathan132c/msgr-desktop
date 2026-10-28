'use strict';
// Diagnostics consent toggle (MSGR-16.15-DESKTOP). A bundled classic script (CSP script-src 'self'): it reaches the
// main process ONLY through the frozen window.msgr.invoke bridge over the two reviewed diagnostics channels, and
// shows the PERSISTED state the main process returns, never an optimistic one. It defines no globals.
(() => {
  const box = document.getElementById('diagnostics-opt-in');
  const status = document.getElementById('diagnostics-status');
  const bridge = window.msgr;
  if (!box || !status || !bridge) return;
  const show = (state) => {
    box.checked = state.optIn === true;
    box.disabled = false;
    status.textContent = state.collectingThisSession === true ? 'Crash reports are collected on this device only.' : 'Crash reports are off.';
  };
  const unavailable = () => { box.disabled = true; status.textContent = 'The diagnostics setting is unavailable.'; };
  const reload = () => bridge.invoke('diagnostics.consent', {});
  reload().then(show, unavailable);
  box.addEventListener('change', () => {
    box.disabled = true;
    bridge.invoke('diagnostics.setConsent', { optIn: box.checked }).then(show, () => reload().then((state) => {
      show(state);
      status.textContent = 'The change was not saved. ' + status.textContent;
    }, unavailable));
  });
})();
