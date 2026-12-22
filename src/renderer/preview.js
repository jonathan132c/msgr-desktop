'use strict';
// Private link previews (MSGR-14.16-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global,
// loaded after compose.js. Its only authority is window.msgr.invoke over drafts.set / preview.generate / preview.cancel / preview.card and
// the existing messages.openUrl; it names chats and messages only by opaque refs and never handles a URL (no link text is sent
// that the composer does not already hold: the draft itself). It never stores locally or logs anything.
//   - Composer: while a DIRECT chat's draft holds an https link, #composer-preview offers Generate preview (the phone of
//     record's explicit action, MSGR-5.13-IOS, kept beside the automatic trigger below; a group or Note to Self never gets a card, so it is never offered there). Only a
//     TRUSTED click asks preview.generate {ref, text}; the main process decides everything (the synced "Generate link previews"
//     setting, the draft's first https link, a direct chat), fetches the page there and stages the card for that chat's next
//     send. Keyboard focus moves to Remove while it is made; "Generating link preview…" and then the made card are said in
//     #composer-note (role=status). The chip shows the card's title and description as text nodes with Remove; Remove,
//     Escape in the field, opening another chat, or an edit that changes or deletes the draft's first https link asks
//     preview.cancel (the fetch is aborted). Send never waits: messages.send consumes the staged card in the main process (or
//     sends plain text while it is still being made), so once a send was answered the chip is cleared. A preview that could
//     not be made is said in #composer-note: the message will go without one.
//   - MSGR-14.27-DESKTOP: while composing, the card is also made AUTOMATICALLY. Every edit of the field (typing or a paste,
//     both an `input` event) re-arms ONE idle timer (autoIdleMs, above the boundary's 1000 ms throttle) while Generate preview
//     is offered and not in edit mode; its expiry runs the very same save-then-preview.generate sequence as the trusted click
//     (no second fetch path: the main process still checks the synced setting, the saved draft and its throttle, so with the
//     setting off nothing is fetched and the answered `off` stops all further asks). A chat switch, an answered send or an
//     unhandled Escape stop the armed timer; a field cleared by a send has no link left at expiry. The automatic trigger is
//     quiet: focus stays in the field, "Generating…" and failures are not said (the made card is), and a link whose
//     automatic preview failed is not asked again automatically (no retry loop) until the draft's first https link changes.
//     A card the user removed (Remove, Escape) is not regenerated automatically while the draft keeps that first https link
//     (per chat; a changed link or an answered send forgets it); Generate preview stays offered and overrides it.
//     MSGR-11.181-DESKTOP: an expiry while Generate preview itself has keyboard focus (tabbed to, no input) makes nothing, so
//     the automatic start never disables and hides the focused control.
//   - Transcript: every message row of the ACTIVE #transcript whose text holds an https link is asked ONCE per text over
//     preview.card (by the selected chat's ref and the row's message ref; a chat switch during an ask drops its answer and
//     asks nothing more for the previous chat, MSGR-11.103-DESKTOP) and a stored card is rendered INTO the bubble as its FIRST
//     child, div.msg-preview, before the text in DOM, focus and reading order as it shows (no CSS order; MSGR-11.103-DESKTOP)
//     (title / description as textContent only, never HTML), from stored data only: nothing is fetched. A trusted
//     click or Enter / Space on it asks the existing messages.openUrl with the card link's index (the main process re-derives
//     and opens it in the OS browser); a card outside #transcript (a multi-chat preview column) opens nothing.
// Signals (attributes only): #composer-preview data-state none | offer | loading | ready and data-answers (answered generates,
// explicit and automatic);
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
  // What this script last said in #composer-note: only that is cleared again (compose.js owns everything else said there).
  let spoken = '';
  const say = (s) => { if (note) { note.hidden = s === ''; note.textContent = s; spoken = s; } };
  const unsay = () => { if (note && spoken !== '' && note.textContent === spoken) say(''); };
  const selected = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true') ?? null;
  const selectedRef = () => selected()?.dataset.ref ?? '';
  const httpsLink = (s) => /(^|\s|[("'<[])https:\/\/[a-z0-9]/i.test(String(s));
  // The draft's first https link, by the SAME grammar as src/main/links.ts messageLinks() (kept verbatim; test/links.test.mjs
  // pins it): display only, so the chip drops a staged card the moment the draft's first https link is no longer the one it
  // was made for. The main process still decides what is sent (link-preview.ts take()).
  const maxLinkLength = 2048;
  const linkGrammar = /^https?:\/\/(?!(?:[a-z0-9-]+\.)*(?:\d+|0x[0-9a-f]*)(?:[:/?#]|$))(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?::(\d{1,5}))?(?:[/?#][\x21\x23-\x5b\x5d-\x7e]*)?$/i;
  const leading = '("\'<[', trailing = '.,;:!?\'">]';
  const tally = (s, c) => s.split(c).length - 1;
  const messageLinks = (text) => {
    const found = [];
    for (const word of text.matchAll(/\S+/g)) {
      const w = word[0], at = word.index ?? 0;
      let s = 0, e = w.length;
      while (s < e && leading.includes(w[s])) s++;
      const opens = tally(w.slice(s, e), '(');
      let closes = tally(w.slice(s, e), ')');
      for (;;) {
        const last = w[e - 1];
        if (e > s && trailing.includes(last)) e--;
        else if (e > s && last === ')' && opens < closes) { closes--; e--; } else break;
      }
      const core = w.slice(s, e), m = core.length <= maxLinkLength ? linkGrammar.exec(core) : null;
      if (m !== null && (m[1] === undefined || Number(m[1]) <= 65_535)) found.push({ start: at + s, end: at + e, url: core });
    }
    return found;
  };
  const firstHttps = (s) => messageLinks(String(s)).find((l) => /^https:/i.test(l.url))?.url ?? null;
  let ref = '', asked = 0, answers = 0, cards = 0, staged = null, off = false;
  const show = (state, t = '', d = '') => {
    chip.dataset.state = state; chip.hidden = state === 'none';
    title.textContent = state === 'loading' ? 'Generating preview…' : t; text.textContent = d;
    generate.hidden = state !== 'offer' && state !== 'loading'; generate.disabled = state === 'loading'; remove.hidden = state !== 'ready' && state !== 'loading';
    if (state !== 'ready' && state !== 'loading') staged = null;
  };
  const busy = () => chip.dataset.state === 'ready' || chip.dataset.state === 'loading';
  /** The offer follows the draft: Generate preview while a DIRECT chat's draft holds an https link and nothing is staged or
   * being made (a group or Note to Self never gets a card, so it is never offered there). */
  const offer = () => { if (busy()) return; show(!off && ref !== '' && selected()?.dataset.kind === 'direct' && firstHttps(field.value) !== null ? 'offer' : 'none'); };
  /** Drops the staged card of `chat` (and any fetch for it) in the main process; nothing is said. */
  const cancel = (chat) => { asked++; if (chat !== '') void bridge.invoke('preview.cancel', { ref: chat }).catch(() => null); };
  // MSGR-14.27-DESKTOP: the automatic trigger. Per chat ref: the first https link whose card the user removed, and the one
  // whose automatic preview failed; neither is asked again automatically while it stays the draft's first https link.
  const autoIdleMs = 1200, dismissed = new Map(), autoFailed = new Map();
  let autoTimer = null;
  const disarm = () => { if (autoTimer !== null) { clearTimeout(autoTimer); autoTimer = null; } };
  // compose.js keeps an edited message separate from the chat draft: no save may ever persist edit text.
  // MSGR-11.181-DESKTOP: Tab fires no input, so a timer armed by typing survives a move to Generate preview; an automatic start
  // then would disable and hide the focused control, dropping keyboard focus to the document. While Generate has focus the
  // expiry makes nothing (the user is about to press it; explicit always overrides) and the next input re-arms.
  const autoEligible = () => {
    const url = firstHttps(field.value);
    return chip.dataset.state === 'offer' && composer?.dataset.mode !== 'edit' && url !== null && dismissed.get(ref) !== url && autoFailed.get(ref) !== url
      && document.activeElement !== generate;
  };
  /** Re-armed by every edit of the field; its expiry re-checks everything, since a switch, a send or edit mode may come first. */
  const arm = () => {
    disarm();
    if (autoEligible()) autoTimer = setTimeout(() => { autoTimer = null; if (autoEligible()) void start('auto'); }, autoIdleMs);
  };
  /** Makes the draft's first https link's card: on the trusted Generate preview click ('explicit') or the idle trigger ('auto'),
   * through the same save and preview.generate. */
  const start = async (trigger) => {
    const explicit = trigger === 'explicit';
    const chat = ref, mine = ++asked, draft = String(field.value);
    disarm();
    show('loading'); staged = firstHttps(draft);
    const url = staged;
    // Generate is disabled now and hidden once the card shows: keyboard focus moves to Remove (shown in both states). The
    // automatic trigger leaves focus in the field and says nothing until a card is made. An explicit Generate overrides a removal.
    if (explicit) { dismissed.delete(chat); remove.focus(); say('Generating link preview…'); }
    // The normal composer save is debounced. Persist this action's snapshot first; main independently compares it
    // with Messages.draft(). First wait on the composer's own save signal, including an earlier write still in flight.
    if (composer && Number(composer.dataset.saving ?? 0) > 0) await new Promise((resolve) => {
      const observer = new MutationObserver(() => { if (Number(composer.dataset.saving ?? 0) === 0) { observer.disconnect(); resolve(); } });
      observer.observe(composer, { attributes: true, attributeFilter: ['data-saving'] });
    });
    const current = () => mine === asked && ref === chat && firstHttps(field.value) === staged && composer?.dataset.state !== 'sending';
    if (!current()) return;
    const saved = await bridge.invoke('drafts.set', { ref: chat, text: draft }).catch(() => null);
    // Never start a fetch for an action cancelled while saving, a sent message, another chat, or an edited first link.
    if (!current()) return;
    const a = saved?.saved === true ? await bridge.invoke('preview.generate', { ref: chat, text: draft }).catch(() => null) : null;
    chip.dataset.answers = String(++answers);
    // A Remove, a chat switch, a send or an edited link meanwhile made this answer stale: it shows and says nothing.
    if (mine !== asked || ref !== chat) return;
    const state = a && typeof a.state === 'string' ? a.state : 'failed';
    // The synced setting applies to this linked renderer session. Only a current answer may disable further offers;
    // reloading/relinking creates a fresh context, and a stale answer cannot change a newer chat or action.
    if (state === 'off') off = true;
    if (state === 'ready') {
      const t = String(a.title ?? ''), d = String(a.description ?? '');
      show('ready', t, d); say(`Link preview added: ${t || d}. It will be sent with your message.`);
      return;
    }
    // A failed (or throttled, refused, `none`) automatic preview is quiet and never retried automatically for this link.
    if (!explicit && state !== 'cancelled') autoFailed.set(chat, url);
    const onRemove = document.activeElement === remove;
    show('none'); offer();
    if (onRemove) (generate.hidden ? field : generate).focus();
    if (state === 'cancelled' || !explicit) unsay(); else say(told[state] ?? told.failed);
  };
  generate.addEventListener('click', (event) => {
    if (event.isTrusted !== true || ref === '' || chip.dataset.state !== 'offer' || composer?.dataset.mode === 'edit') return;
    void start('explicit');
  });
  /** The user removed the chip's card (or its making): it is not made again automatically for the same first https link. */
  const dismiss = () => { if (staged !== null) dismissed.set(ref, staged); cancel(ref); show('none'); offer(); unsay(); };
  remove.addEventListener('click', () => { if (ref === '') return; dismiss(); field.focus(); });
  field.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || composer?.dataset.mode === 'edit') return;
    disarm();
    if (busy()) dismiss();
  });
  field.addEventListener('input', () => {
    const url = firstHttps(field.value);
    // A staged (or still being made) card whose link the draft no longer starts with would not be sent: it goes now.
    if (busy() && url !== staged) { cancel(ref); show('none'); unsay(); }
    if (dismissed.has(ref) && dismissed.get(ref) !== url) dismissed.delete(ref);
    if (autoFailed.has(ref) && autoFailed.get(ref) !== url) autoFailed.delete(ref);
    offer(); arm();
  });
  // Every answered send consumed (or dropped) the chat's staged card in the main process: the chip goes with it, and the
  // next draft starts afresh (no removal or failure remembered).
  if (composer) new MutationObserver(() => {
    disarm(); dismissed.delete(ref); autoFailed.delete(ref);
    if (chip.dataset.state === 'ready' || chip.dataset.state === 'loading') { asked++; show('none'); }
    offer();
  }).observe(composer, { attributes: true, attributeFilter: ['data-sends'] });
  // After ui.js (and compose.js) handled the click, the selected row names the open chat: the previous chat's card is dropped.
  rows.addEventListener('click', () => {
    const next = selectedRef();
    if (next === ref) return;
    disarm();
    if (chip.dataset.state === 'ready' || chip.dataset.state === 'loading') cancel(ref);
    ref = next; show('none'); offer();
  });
  ref = selectedRef(); show('none'); offer();

  // The transcript: stored cards only.
  if (!transcript) return;
  const boxOf = (row) => (row.className === 'msg-own' ? row : row.className === 'msg' ? row.children[0] ?? null : null);
  const cardOf = (box) => Array.from(box.children).find((c) => c.className === 'msg-preview') ?? null;
  // The message text: the bubble's first child that is not its (leading) quote block or card (MSGR-11.89-DESKTOP) or a group
  // row's author line (MSGR-6.11-DESKTOP: its text is a name, never a link).
  const textOf = (box) => Array.from(box.children).find((c) => c.className !== 'msg-preview' && c.className !== 'msg-quote' && c.className !== 'msg-author')?.textContent ?? '';
  const inTranscript = (node) => { for (let e = node; e; e = e.parentNode) if (e === transcript) return true; return false; };
  const open = (card, event) => {
    if (event.isTrusted !== true || !inTranscript(card)) return;
    const row = card.parentNode?.className === 'msg-own' ? card.parentNode : card.parentNode?.parentNode;
    const chat = selectedRef(), index = Number(card.dataset.index);
    if (!row || chat === '' || !Number.isInteger(index) || index < 0) return;
    void bridge.invoke('messages.openUrl', { chatRef: chat, messageRef: String(row.dataset.messageRef ?? ''), index }).catch(() => null);
  };
  const render = (box, a) => {
    // A card that names nothing is never shown (the main process answers none for it too): no empty focusable link.
    if (String(a.title ?? '') === '' && String(a.description ?? '') === '') return;
    const card = document.createElement('div'); card.className = 'msg-preview'; card.tabIndex = 0; card.setAttribute('role', 'link');
    const t = document.createElement('span'); t.className = 'msg-preview-title'; t.textContent = String(a.title ?? '');
    const d = document.createElement('span'); d.className = 'msg-preview-text'; d.textContent = String(a.description ?? '');
    if (t.textContent !== '') card.appendChild(t);
    if (d.textContent !== '') card.appendChild(d);
    card.dataset.index = String(a.index);
    card.setAttribute('aria-label', `Link preview: ${[t.textContent, d.textContent].filter((s) => s !== '').join('. ')}. Open link`);
    card.addEventListener('click', (event) => open(card, event));
    card.addEventListener('keydown', (event) => { if ((event.key === 'Enter' || event.key === ' ') && event.repeat !== true) { event.preventDefault?.(); open(card, event); } });
    // MSGR-11.103-DESKTOP: the bubble's FIRST child, so DOM, focus and reading order put it before the text exactly where it
    // shows (no CSS order); search.js / quote.js / compose.js read the text, meta and file after a leading card.
    // MSGR-11.89-DESKTOP: a quoting row's quote block (search.js) stays first: the card goes right after it, before the text.
    // MSGR-6.11-DESKTOP: a group row's author line leads both, so the card goes after every leading author / quote child.
    let at = 0; while (['msg-author', 'msg-quote'].includes(box.children[at]?.className)) at += 1;
    box.insertBefore(card, box.children[at] ?? null);
  };
  let scanning = false, again = false, stale = null;
  /** Asks each shown row's card once per text (one at a time), dropping a card whose text changed (an edit drops it).
   * MSGR-11.103-DESKTOP: another chat opened while an ask was awaited ends this pass: that answer is dropped (never rendered),
   * its row unmarked so it is asked again once shown, and nothing more is asked for the previous chat: the rows still shown
   * belong to the load the pass began on (#transcript data-load), so no pass runs again until a newer load (search.js's
   * load, a failed one, or multichat.js's kept hand-back) has landed, which the observer below sees. A row no longer in
   * #transcript is never asked. */
  const scan = async () => {
    if (scanning) { again = true; return; }
    scanning = true;
    try {
      do {
        again = false;
        const load = transcript.dataset.load ?? '';
        if (stale !== null && load === stale) break;
        stale = null;
        const chat = selectedRef();
        for (const row of Array.from(transcript.children)) {
          const box = boxOf(row), body = box ? textOf(box) : '';
          if (!box || row.parentNode !== transcript || row.dataset.previewText === body) continue;
          row.dataset.previewText = body;
          cardOf(box)?.remove();
          if (chat === '' || !httpsLink(body) || ['attachment', 'video', 'viewOnce'].includes(row.dataset.kind)) continue;
          const a = await bridge.invoke('preview.card', { chatRef: chat, messageRef: String(row.dataset.messageRef ?? '') }).catch(() => null);
          transcript.dataset.cards = String(++cards);
          if (selectedRef() !== chat) { delete row.dataset.previewText; stale = load; again = true; break; }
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
