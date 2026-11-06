'use strict';
// Private link previews (MSGR-14.16-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global,
// loaded after compose.js. Its only authority is window.msgr.invoke over preview.generate / preview.cancel / preview.card and
// the existing messages.openUrl; it names chats and messages only by opaque refs and never handles a URL (no link text is sent
// that the composer does not already hold: the draft itself). It never stores or logs anything.
//   - Composer: while the open chat's draft holds an https link, #composer-preview offers Generate preview (the phone of
//     record's explicit action, MSGR-5.13-IOS). Only a TRUSTED click asks preview.generate {ref, text}; the main process decides
//     everything (the synced "Generate link previews" setting, the draft's first https link, a direct chat), fetches the page
//     there and stages the card for that chat's next send. The chip then shows the card's title and description as text
//     nodes with Remove; Remove, Escape in the field or opening another chat asks preview.cancel (the fetch is aborted, nothing
//     is said). Send never waits: messages.send consumes the staged card in the main process (or sends plain text while it is
//     still being made), so once a send was answered the chip is cleared. A preview that could not be made is said in
//     #composer-note (role=status): the message will go without one.
//   - Transcript: every message row of the ACTIVE #transcript whose text holds an https link is asked ONCE per text over
//     preview.card (by the selected chat's ref and the row's message ref) and a stored card is rendered INTO the bubble as
//     div.msg-preview (title / description as textContent only, never HTML), from stored data only: nothing is fetched. A trusted
//     click or Enter / Space on it asks the existing messages.openUrl with the card link's index (the main process re-derives
//     and opens it in the OS browser); a card outside #transcript (a multi-chat preview column) opens nothing.
// Signals (attributes only): #composer-preview data-state none | offer | loading | ready and data-answers (answered generates);
// #transcript data-cards (answered card asks). Named gap: the design of record (Desktop.dc.html) has no link-preview artboard;
// the chip reuses the quote chip's surface row and the card the quoted block's vocabulary (workspace.css .composer-preview,
// .msg-preview).
(() => {
  const by = (id) => document.getElementById(id);
  const chip = by('composer-preview'), generate = by('composer-preview-generate'), remove = by('composer-preview-remove'), title = by('composer-preview-title');
  const text = by('composer-preview-text'), field = by('composer-field'), rows = by('chat-rows'), note = by('composer-note'), composer = by('composer'), transcript = by('transcript');
  const bridge = window.msgr;
  if (!bridge || !chip || !generate || !remove || !title || !text || !field || !rows) return;
  const told = Object.freeze({ failed: "Couldn't make a link preview. Your message will send without one.", none: 'No web link to preview here. Only https links get a preview.',
    off: 'Link previews are off. Turn on Generate link previews in your phone\'s Privacy settings.' });
  const say = (s) => { if (note) { note.hidden = s === ''; note.textContent = s; } };
  const selectedRef = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true')?.dataset.ref ?? '';
  const httpsLink = (s) => /(^|\s|[("'<[])https:\/\/[a-z0-9]/i.test(String(s));
  let ref = '', asked = 0, answers = 0, cards = 0;
  const show = (state, t = '', d = '') => {
    chip.dataset.state = state; chip.hidden = state === 'none';
    title.textContent = state === 'loading' ? 'Generating preview…' : t; text.textContent = d;
    generate.hidden = state !== 'offer' && state !== 'loading'; generate.disabled = state === 'loading'; remove.hidden = state !== 'ready' && state !== 'loading';
  };
  /** The offer follows the draft: Generate preview while it holds an https link and nothing is staged or being made. */
  const offer = () => { if (chip.dataset.state === 'ready' || chip.dataset.state === 'loading') return; show(ref !== '' && httpsLink(field.value) ? 'offer' : 'none'); };
  /** Drops the staged card of `chat` (and any fetch for it) in the main process; nothing is said. */
  const cancel = (chat) => { asked++; if (chat !== '') void bridge.invoke('preview.cancel', { ref: chat }).catch(() => null); };
  generate.addEventListener('click', async (event) => {
    if (event.isTrusted !== true || ref === '' || chip.dataset.state !== 'offer') return;
    const chat = ref, mine = ++asked;
    show('loading'); say('');
    const a = await bridge.invoke('preview.generate', { ref: chat, text: String(field.value) }).catch(() => null);
    chip.dataset.answers = String(++answers);
    // A Remove, a chat switch or a send meanwhile made this answer stale: it shows and says nothing.
    if (mine !== asked || ref !== chat) return;
    const state = a && typeof a.state === 'string' ? a.state : 'failed';
    if (state === 'ready') { show('ready', String(a.title ?? ''), String(a.description ?? '')); return; }
    show('none'); offer();
    if (state !== 'cancelled') say(told[state] ?? told.failed);
  });
  remove.addEventListener('click', () => { if (ref === '') return; cancel(ref); show('none'); offer(); field.focus(); });
  field.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || (chip.dataset.state !== 'ready' && chip.dataset.state !== 'loading') || composer?.dataset.mode === 'edit') return;
    cancel(ref); show('none'); offer();
  });
  field.addEventListener('input', () => offer());
  // Every answered send consumed (or dropped) the chat's staged card in the main process: the chip goes with it.
  if (composer) new MutationObserver(() => { if (chip.dataset.state === 'ready' || chip.dataset.state === 'loading') { asked++; show('none'); } offer(); })
    .observe(composer, { attributes: true, attributeFilter: ['data-sends'] });
  // After ui.js (and compose.js) handled the click, the selected row names the open chat: the previous chat's card is dropped.
  rows.addEventListener('click', () => {
    const next = selectedRef();
    if (next === ref) return;
    if (chip.dataset.state === 'ready' || chip.dataset.state === 'loading') cancel(ref);
    ref = next; show('none'); offer();
  });
  ref = selectedRef(); show('none'); offer();

  // The transcript: stored cards only.
  if (!transcript) return;
  const boxOf = (row) => (row.className === 'msg-own' ? row : row.className === 'msg' ? row.children[0] ?? null : null);
  const cardOf = (box) => Array.from(box.children).find((c) => c.className === 'msg-preview') ?? null;
  const inTranscript = (node) => { for (let e = node; e; e = e.parentNode) if (e === transcript) return true; return false; };
  const open = (card, event) => {
    if (event.isTrusted !== true || !inTranscript(card)) return;
    const row = card.parentNode?.className === 'msg-own' ? card.parentNode : card.parentNode?.parentNode;
    const chat = selectedRef(), index = Number(card.dataset.index);
    if (!row || chat === '' || !Number.isInteger(index) || index < 0) return;
    void bridge.invoke('messages.openUrl', { chatRef: chat, messageRef: String(row.dataset.messageRef ?? ''), index }).catch(() => null);
  };
  const render = (box, a) => {
    const card = document.createElement('div'); card.className = 'msg-preview'; card.tabIndex = 0; card.setAttribute('role', 'link');
    const t = document.createElement('span'); t.className = 'msg-preview-title'; t.textContent = String(a.title ?? '');
    const d = document.createElement('span'); d.className = 'msg-preview-text'; d.textContent = String(a.description ?? '');
    if (t.textContent !== '') card.appendChild(t);
    if (d.textContent !== '') card.appendChild(d);
    card.dataset.index = String(a.index);
    card.setAttribute('aria-label', `Link preview: ${[t.textContent, d.textContent].filter((s) => s !== '').join('. ')}. Open link`);
    card.addEventListener('click', (event) => open(card, event));
    card.addEventListener('keydown', (event) => { if ((event.key === 'Enter' || event.key === ' ') && event.repeat !== true) { event.preventDefault?.(); open(card, event); } });
    // After the text and meta line (search.js keeps children[0] / [1] / [2] in place); workspace.css orders it above the text.
    box.insertBefore(card, box.children[2] ?? null);
  };
  let scanning = false, again = false;
  /** Asks each shown row's card once per text (one at a time), dropping a card whose text changed (an edit drops it). */
  const scan = async () => {
    if (scanning) { again = true; return; }
    scanning = true;
    try {
      do {
        again = false;
        const chat = selectedRef();
        for (const row of Array.from(transcript.children)) {
          const box = boxOf(row), body = box?.children[0]?.textContent ?? '';
          if (!box || row.dataset.previewText === body) continue;
          row.dataset.previewText = body;
          cardOf(box)?.remove();
          if (chat === '' || !httpsLink(body) || row.dataset.kind === 'attachment') continue;
          const a = await bridge.invoke('preview.card', { chatRef: chat, messageRef: String(row.dataset.messageRef ?? '') }).catch(() => null);
          transcript.dataset.cards = String(++cards);
          if (a && a.state === 'card' && row.parentNode === transcript && row.dataset.previewText === body && cardOf(box) === null) render(box, a);
        }
      } while (again);
    } finally { scanning = false; }
  };
  const observer = new MutationObserver(() => { void scan(); });
  observer.observe(transcript, { childList: true });
  observer.observe(transcript, { attributes: true, attributeFilter: ['data-load', 'data-refreshed'] });
  void scan();
})();
