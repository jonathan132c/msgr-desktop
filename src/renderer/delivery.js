'use strict';
// Delivery status (MSGR-12.12-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority is the
// frozen window.msgr.invoke bridge over delivery.status (read-only: the connection state and how many queued sends are
// pending or parked; it carries no message, recipient or key, so a row shows only its delivery state). While this computer
// is linked the region shows the connection line and one row per queued send: "Pending" until the server accepted it,
// "Not sent" when the server refused the device list. Text is written with textContent and rows are rebuilt only when a
// count changes, so a poll does not re-announce the same text in the live region. data-state is written last, once per
// answer (the test loader's signal).
(() => {
  const region = document.getElementById('delivery');
  if (!region) return;
  const by = (id) => document.getElementById(id);
  const status = by('delivery-status'), list = by('delivery-pending');
  const copy = {
    online: 'Connected. Messages arrive while this app is running.',
    offline: 'Offline. Messages you send wait on this computer and go out when it reconnects.',
    incompatible: 'This version of the app can no longer send or receive messages. Update it to continue.',
  };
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
  const render = (s) => {
    const shown = s.state === 'online' || s.state === 'offline' || s.state === 'incompatible';
    region.hidden = !shown;
    write(status, shown ? copy[s.state] : '');
    rows(shown ? count(s.pending) : 0, shown ? count(s.parked) : 0);
    region.dataset.state = s.state;
  };
  const bridge = window.msgr;
  if (!bridge) { render({ state: 'unavailable', pending: 0, parked: 0 }); return; }
  // The main process does not push. One timer at a time, re-armed after each answer: every second while not linked or
  // with sends queued (so a flush shows promptly), every five seconds otherwise. A failed answer hides the region but
  // keeps polling at the slow interval, so one transient failure never hides queued sends until a reload.
  let timer = null;
  const unavailable = { state: 'unavailable', pending: 0, parked: 0 };
  const refresh = () => bridge.invoke('delivery.status', {}).then((s) => { render(s); return s; },
    () => { render(unavailable); return unavailable; });
  const schedule = (s) => {
    if (timer !== null) return;
    const busy = s.state === 'unlinked' || count(s.pending) > 0;
    timer = setTimeout(() => { timer = null; void refresh().then(schedule); }, busy ? 1000 : 5000);
  };
  void refresh().then(schedule);
})();
