'use strict';
// Settings > Linked devices (MSGR-12.9-DESKTOP). A classic deferred script wrapped so it adds no global. Its only
// authority is the frozen window.msgr.invoke bridge over settings.devices (a READ-ONLY view of this computer: the list
// offers no way to link another device) and unlink.confirm. "Unlink this computer" opens a confirm dialog in the
// renderer; Cancel closes it WITHOUT any request, so the link is untouched; Confirm sends unlink.confirm, after which
// the main process wipes this computer and reloads the window to the link screen. Text is written with textContent.
(() => {
  const region = document.getElementById('devices');
  if (!region) return;
  const by = (id) => document.getElementById(id);
  const name = by('devices-name'), status = by('devices-status'), open = by('unlink-open');
  const dialog = by('unlink-dialog'), cancel = by('unlink-cancel'), confirm = by('unlink-confirm');
  const messages = { linked: 'This computer is linked to your phone.', unlinked: 'This computer is not linked.',
    unlinking: 'Unlinking this computer.', unreadable: 'Secure storage on this computer cannot be read.',
    unavailable: 'Linked devices are unavailable.' };
  // Shown whenever a remote revocation is still owed: the server was unreachable, or (unlink over unreadable secure
  // storage) this computer's own device id could not be read, so nothing could be sent.
  const pendingNote = ' The server could not be told, so also remove this computer from Linked devices on your phone.';
  const render = (s) => {
    name.textContent = s.deviceName;
    status.textContent = (messages[s.state] ?? messages.unavailable) + (s.remoteRevocationPending === true && s.state !== 'linked' ? pendingNote : '');
    open.hidden = !(s.state === 'linked' || s.state === 'unreadable');
    region.dataset.state = s.state;
  };
  const unavailable = () => render({ state: 'unavailable', deviceName: '', remoteRevocationPending: false });
  const bridge = window.msgr;
  if (!bridge) { unavailable(); return; }
  const showDialog = (shown) => {
    dialog.hidden = !shown; open.disabled = shown;
    region.dataset.dialog = shown ? 'open' : 'closed';
    (shown ? cancel : open).focus?.();
  };
  const refresh = () => bridge.invoke('settings.devices', {}).then(render, unavailable);
  open.addEventListener('click', () => showDialog(true));
  // Cancel is renderer-local: nothing is sent, so the link and every stored byte stay as they were.
  cancel.addEventListener('click', () => showDialog(false));
  dialog.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !confirm.disabled) showDialog(false); });
  confirm.addEventListener('click', () => {
    confirm.disabled = true; cancel.disabled = true; status.textContent = messages.unlinking;
    const done = () => { confirm.disabled = false; cancel.disabled = false; showDialog(false); return refresh(); };
    bridge.invoke('unlink.confirm', {}).then(done, done);
  });
  void refresh();
})();
