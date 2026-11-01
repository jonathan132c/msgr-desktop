'use strict';
// Message requests (MSGR-13.6-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority is the
// frozen window.msgr.invoke bridge over chats.requests, chats.request and chats.accept (no aci, number, hash or key crosses:
// a request is its opaque row ref, title, kind and whether Accept applies). The message-request summary row chats.js keeps
// (#chat-requests, "1 message request") opens the separate requests list (#requests): each request is a row with the chat
// row's avatar and name ("Unknown" without a title) and, for a direct request, an Accept button. Opening, reading and closing
// the list send nothing anywhere (the main process answers from the encrypted store); only Accept writes, and it is applied
// locally and synced to this account's other devices, never sent to the requester. An accepted request leaves the list
// (chats.js shows it among the chats on its next poll); one that is no longer a request (accepted elsewhere, gone) is
// dropped with a note, and a failed Accept keeps the row with the reason. Escape or Close returns focus to the summary row;
// one Accept runs at a time. Text is written with textContent only. Signal: #requests data-state once per list step.
(() => {
  const by = (id) => document.getElementById(id);
  const entry = by('chat-requests'), panel = by('requests'), rows = by('request-rows'), note = by('requests-note'), dismiss = by('requests-close');
  const bridge = window.msgr;
  if (!bridge || !entry || !panel || !rows || !note || !dismiss) return;
  const tints = ['', 'orange', 'green', 'blue', 'purple'];
  const el = (tag, cls) => { const n = document.createElement(tag); n.className = cls; return n; };
  const count = (n) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(500, Math.round(n))) : 0);
  const initials = (title) => {
    const words = title.split(/\s+/).filter((w) => w !== ''), first = (w) => (w === undefined ? '' : Array.from(w)[0].toUpperCase());
    return words.length > 1 ? first(words[0]) + first(words[words.length - 1]) : first(words[0]);
  };
  const say = (text) => { note.hidden = text === ''; note.textContent = text; };
  let session = null, accepting = false;

  const row = (r) => {
    const title = typeof r.title === 'string' && r.title !== '' ? r.title : 'Unknown', tint = tints[parseInt(r.ref.slice(-2), 16) % tints.length] || '';
    const item = el('div', 'request-row'), avatar = el('span', tint ? `avatar tint-${tint}` : 'avatar'), name = el('span', 'request-row-name');
    item.setAttribute('role', 'listitem'); item.dataset.ref = r.ref; item.dataset.title = title;
    avatar.setAttribute('aria-hidden', 'true'); avatar.textContent = initials(title); name.textContent = title;
    item.append(avatar, name);
    if (r.acceptable === true) {
      const accept = el('button', 'button-accent request-accept'); accept.type = 'button'; accept.textContent = 'Accept';
      accept.setAttribute('aria-label', `Accept ${title}`); accept.addEventListener('click', () => { void acceptOne(item); });
      item.append(accept);
    }
    return item;
  };
  /** Loads the list: one chats.requests, then every chats.request of that snapshot in one parallel batch. */
  const load = async (state, message = '') => {
    const mine = session;
    const s = await bridge.invoke('chats.requests', {}).catch(() => null);
    const answers = s === null || s.linked !== true ? [] : await Promise.all(Array.from({ length: count(s.count) },
      (_, index) => bridge.invoke('chats.request', { index }).catch(() => null)));
    if (session !== mine || mine === null) return;
    const list = answers.filter((r) => r && r.found === true && typeof r.ref === 'string' && /^[0-9a-f]{32}$/.test(r.ref));
    rows.replaceChildren(...list.map(row));
    const failed = s === null || answers.length !== list.length;
    if (failed) say(list.length === 0 ? 'Message requests are unavailable right now. Close and try again.' : 'Some requests could not be loaded.');
    else say([message, list.length === 0 ? 'No message requests.' : ''].filter((t) => t !== '').join(' '));
    panel.dataset.state = failed ? 'unavailable' : state;
  };
  const open = async () => {
    if (!panel.hidden) return;
    session = {}; rows.replaceChildren(); say('');
    panel.hidden = false; entry.setAttribute('aria-expanded', 'true');
    dismiss.focus();
    await load('ready');
  };
  const close = () => {
    if (panel.hidden) return;
    session = null; panel.hidden = true; entry.setAttribute('aria-expanded', 'false'); rows.replaceChildren(); say('');
    entry.focus();
    panel.dataset.state = 'closed';
  };
  async function acceptOne(item) {
    if (accepting || session === null) return;
    accepting = true;
    try {
      const r = await bridge.invoke('chats.accept', { ref: item.dataset.ref }).catch(() => null);
      if (session === null) return;
      if (r === null) { say(`Couldn't accept ${item.dataset.title}. Try again.`); panel.dataset.state = 'failed'; return; }
      await load(r.done === true ? 'accepted' : 'stale', r.done === true ? `${item.dataset.title} moved to your chats.` : `${item.dataset.title} is no longer a request.`);
      // Keep the keyboard in the list: the first remaining request's Accept, else Close.
      const accepts = [...rows.children].map((n) => [...n.children].find((c) => c.tagName === 'BUTTON')).filter(Boolean);
      (accepts[0] ?? dismiss).focus();
    } finally { accepting = false; }
  }
  entry.addEventListener('click', () => { if (panel.hidden) void open(); else close(); });
  dismiss.addEventListener('click', close);
  panel.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); close(); } });
})();
