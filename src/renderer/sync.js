'use strict';
// Conversations (MSGR-12.7-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority is the
// frozen window.msgr.invoke bridge over sync.status and sync.conversations (MSGR-11.126-DESKTOP; read-only: the phone-synced initial state as a
// state, counts and two privacy switches, and ordered titles, kinds and pinned flags; never an
// aci, number, hash or key). While this computer is linked the region says whether the phone's chats are on their way and,
// once applied, lists every accepted conversation (pinned first) by its title, "Unknown" when the phone has none; message
// requests are counted, never listed. Text is written with textContent; the rows are fetched only when the status's
// revision or listed count moves and rebuilt only when the shown contents or ordering change (MSGR-11.69-DESKTOP), so a
// poll does not re-announce the same text. data-state is written last, once per answer (the test loader's signal).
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
  let shown = '', seen = '';
  const label = (row) => `${typeof row.title === 'string' && row.title !== '' ? row.title : 'Unknown'}${row.onTop === true ? ' (pinned)' : ''}`;
  // One freshly validated collection (never one call per row) only when the status's listed count or its revision of the
  // shown titles, pin state and order moved (MSGR-11.69-DESKTOP): a newer snapshot that renames, re-pins or reorders with
  // unchanged counts still refreshes, while an unchanged poll asks for no collection (the MSGR-11.126-DESKTOP bound).
  const rows = async (s) => {
    if (s.state !== 'applied') return;
    const expected = count(s.conversations), token = `${expected}:${s.revision}`;
    if (token === seen) return;
    const answer = expected > 0 ? await bridge.invoke('sync.conversations', {}).catch(() => null) : { rows: [] };
    // A failed or shortened collection keeps the previous list; retry next poll without committing its token or signature.
    // If the snapshot grew since status, retain the expected prefix, as the indexed loop did.
    if (!answer || !Array.isArray(answer.rows) || answer.rows.length < expected) return;
    const labels = answer.rows.slice(0, expected).map(label);
    const signature = JSON.stringify(labels);
    seen = token;
    if (signature === shown) return;
    const items = labels.map((text) => {
      const item = document.createElement('li');
      item.className = 'devices-item';
      item.textContent = text;
      return item;
    });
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
    const revision = String(s.revision ?? 0);
    if (region.dataset.revision !== revision) region.dataset.revision = revision;
  };
  const unavailable = { state: 'unavailable', conversations: 0, requests: 0, contacts: 0, groups: 0 };
  if (!bridge) { render(unavailable); return; }
  // The main process does not push. One timer at a time, re-armed after each answer: every second until the chats are
  // applied, every five seconds after. A failed answer hides the region but keeps polling at the slow interval.
  let timer = null;
  const refresh = () => bridge.invoke('sync.status', {}).then(async (s) => {
    await rows(s);
    if (s.state !== 'applied') { shown = ''; seen = ''; list.replaceChildren(); }
    render(s); return s;
  }, () => { render(unavailable); return unavailable; });
  const schedule = (s) => {
    if (timer !== null) return;
    timer = setTimeout(() => { timer = null; void refresh().then(schedule); }, s.state === 'applied' || s.state === 'unavailable' ? 5000 : 1000);
  };
  void refresh().then(schedule);
})();
