'use strict';
// Conversations (MSGR-12.7-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority is the
// frozen window.msgr.invoke bridge over sync.status and sync.conversation (read-only: the phone-synced initial state as a
// state, counts and two privacy switches, and one listed conversation's title, kind and pinned flag by index; never an
// aci, number, hash or key). While this computer is linked the region says whether the phone's chats are on their way and,
// once applied, lists every accepted conversation (pinned first) by its title, "Unknown" when the phone has none; message
// requests are counted, never listed. Text is written with textContent and rows are rebuilt only when the applied counts
// change, so a poll does not re-announce the same text. data-state is written last, once per answer (the test loader's signal).
(() => {
  const region = document.getElementById('sync');
  if (!region) return;
  const by = (id) => document.getElementById(id);
  const status = by('sync-status'), list = by('sync-list'), settings = by('sync-settings');
  const copy = {
    requesting: 'Getting your chats from your phone. Keep your phone online and the app open.',
    receiving: 'Receiving your chats from your phone.',
    applied: 'Your chats from your phone.',
  };
  const count = (n) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(500, Math.round(n))) : 0);
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const onOff = (label, on) => `${label} ${on === true ? 'on' : 'off'}`;
  const bridge = window.msgr;
  let shown = '';
  // Fetches each listed row by index and rebuilds the list once, in order.
  const rows = async (s) => {
    const signature = s.state === 'applied' ? [s.conversations, s.requests, s.contacts, s.groups].join('/') : '';
    if (signature === shown) return;
    const items = [];
    for (let index = 0; index < count(s.conversations); index++) {
      const row = await bridge.invoke('sync.conversation', { index }).catch(() => null);
      // A failed or vanished row keeps the previous list; the next poll rebuilds it whole.
      if (!row || row.found !== true) return;
      const item = document.createElement('li');
      item.className = 'devices-item';
      item.textContent = `${typeof row.title === 'string' && row.title !== '' ? row.title : 'Unknown'}${row.onTop === true ? ' (pinned)' : ''}`;
      items.push(item);
    }
    shown = signature;
    list.replaceChildren(...items);
  };
  const render = (s) => {
    const shownState = s.state === 'requesting' || s.state === 'receiving' || s.state === 'applied';
    region.hidden = !shownState;
    const requests = count(s.requests);
    write(status, !shownState ? '' : s.state === 'applied' && requests > 0
      ? `${copy.applied} ${requests} message ${requests === 1 ? 'request' : 'requests'}.` : copy[s.state]);
    write(settings, s.state === 'applied' ? [onOff('Read receipts', s.readReceipts), onOff('Link previews', s.linkPreviews)].join(' · ') : '');
    region.dataset.state = s.state;
  };
  const unavailable = { state: 'unavailable', conversations: 0, requests: 0, contacts: 0, groups: 0 };
  if (!bridge) { render(unavailable); return; }
  // The main process does not push. One timer at a time, re-armed after each answer: every second until the chats are
  // applied, every five seconds after. A failed answer hides the region but keeps polling at the slow interval.
  let timer = null;
  const refresh = () => bridge.invoke('sync.status', {}).then(async (s) => {
    await rows(s);
    if (s.state !== 'applied') { shown = ''; list.replaceChildren(); }
    render(s); return s;
  }, () => { render(unavailable); return unavailable; });
  const schedule = (s) => {
    if (timer !== null) return;
    timer = setTimeout(() => { timer = null; void refresh().then(schedule); }, s.state === 'applied' || s.state === 'unavailable' ? 5000 : 1000);
  };
  void refresh().then(schedule);
})();
