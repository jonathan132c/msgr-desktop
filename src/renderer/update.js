'use strict';
// Update UI (MSGR-16.17-DESKTOP). A classic deferred script (module scripts cannot load from file:), wrapped so it
// adds no global. Its only authority is the frozen window.msgr.invoke bridge over the reviewed update.status and
// update.install capabilities; the main process answers update.status from the updater's post-verification offer
// slot only, so the version and release notes shown here always come from verified signed metadata. Text is
// written with textContent, never as HTML.
(() => {
  const region = document.getElementById('update');
  if (!region) return;
  const status = document.getElementById('update-status'), version = document.getElementById('update-version');
  const notes = document.getElementById('update-notes'), install = document.getElementById('update-install');
  const messages = { unconfigured: 'Automatic updates are not configured for this build.', idle: 'No update offered.',
    checking: 'Checking for updates.', current: 'Messenger Desktop is up to date.', downloading: 'Downloading an update.',
    ready: 'An update is ready to install.', installing: 'The installer has been opened.',
    failed: 'The update did not complete. The current version is unchanged.', unavailable: 'Update status is unavailable.' };
  const reasons = { download: 'The download failed.', verification: 'The update failed signature verification.',
    rollback: 'The offered version is older than the installed version.', install: 'The installer could not be opened.' };
  const render = (s) => {
    const offered = (s.state === 'ready' || s.state === 'installing') && s.offeredVersion !== '';
    status.textContent = [messages[s.state] ?? messages.unavailable, reasons[s.reason] ?? ''].filter(Boolean).join(' ');
    version.textContent = offered ? `Version ${s.offeredVersion}` : '';
    notes.textContent = offered ? s.notes : '';
    install.hidden = s.state !== 'ready';
    region.dataset.state = s.state;
  };
  const unavailable = () => render({ state: 'unavailable', reason: '', offeredVersion: '', notes: '' });
  const bridge = window.msgr;
  if (!bridge) { unavailable(); return; }
  const refresh = () => bridge.invoke('update.status', {}).then(render, unavailable);
  install.addEventListener('click', () => {
    install.disabled = true;
    bridge.invoke('update.install', {}).then(refresh, unavailable).finally(() => { install.disabled = false; });
  });
  window.addEventListener('focus', () => { void refresh(); });
  void refresh();
})();
