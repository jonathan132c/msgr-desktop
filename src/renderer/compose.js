'use strict';
// The composer (MSGR-14.1-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global. Its only
// authority is window.msgr.invoke over messages.send / drafts.get / drafts.set; it names a chat only by the opaque row ref
// of the selected chat row (#chat-rows, as search.js does), which the main process re-derives. It never stores, logs or
// sends the text anywhere else.
//   - Enter sends; Shift+Enter is left to the field (a new line). While an IME composition is open (compositionstart ..
//     compositionend, or a keydown the platform marks isComposing / keyCode 229) Enter only commits the composition: nothing
//     is sent and the composed text is kept. Send does the same as Enter.
//   - The field is cleared only after messages.send answered that the text was taken (queued or waiting); otherwise the text
//     stays. Text typed while the send was in flight stays (only the sent prefix goes) and becomes the draft. The sent message then shows through search.js's own transcript re-derive (once per message ref).
//   - Each chat keeps its draft: opening a chat restores drafts.get (unless typing already started), and every change is
//     saved by drafts.set after a short pause, at once when another chat opens.
//   - The field grows with its content up to workspace.css's max-height, then scrolls.
//   - A send that did not go is SAID in #composer-note (role=status, aria-live=polite, textContent only): a refused chat
//     (unsupported: blocked, or a group this account is no longer an active member of) and a failed or unavailable send
//     each name what happened and that the text is still in the field to try again. The note clears on the next send and
//     when another chat opens.
//   - MSGR-14.3-DESKTOP: the composer's typing is reported over typing.set by the same row ref: active on a change that
//     leaves text in the field (repeats for the same chat coalesced to one per second, the window's last change reported
//     when it closes), inactive once it is emptied, its text was sent or another chat opens. The main process
//     (typing.ts) alone decides whether anything leaves (the synced Typing indicators switch, the phone's rhythm); the text
//     itself never crosses.
//   - MSGR-14.4-DESKTOP: the quote chip quote.js fills (#composer-quote, for the chat it was picked in) goes with the send as
//     messages.send `quoteRef` (its opaque message ref, '' without one); once that send was taken the chip is cancelled
//     (a quote picked while it was in flight stays for the next one). The main process re-derives the quote.
// Signals (attributes only): #composer data-state idle | sending | sent | failed | unsupported, data-sends (answered
// sends), data-draft (the ref whose draft was restored) and data-saves (answered draft saves).
// MSGR-14.10-DESKTOP attachments (attachments.* channels): Add attachment (#composer-attach, the artboard's 48 px button)
// asks the MAIN process to show the OS picker (attachments.pick: no path ever reaches this page); a file dropped on the
// conversation or pasted into the field is read here with FileReader only (the renderer has no file or network authority)
// and relayed in 3 MiB base64 chunks (attachments.begin / append, sealed at once in the main process), then sent
// (attachments.send) to the open chat. One file at a time, in order. A refused or failed one is said in #composer-note
// (too large, can't send here, couldn't send, no room while failed uploads wait); while one is relayed and uploaded the note
// says "Sending the attachment…" (data-attach-state sending); every failed upload keeps its staged ref (per chat), and Send retries each of
// that chat's failed uploads, also when the field holds text (which is then sent as well), so none is left silently unsent.
// The transcript row's Save (attachments.save: the OS save dialog in the main process) and Try again (attachments.retry)
// are handled here by delegation on #transcript; each button is usable again once its call is answered (a retry that fails
// straight back into the same state keeps a working Try again); a Save that fails (rejected in the main process) is said in
// #composer-note, a Cancel or a saved file says nothing. Signals: #composer data-attach-state (the last answered
// attachment state) and data-attachments (answered attachment sends); #transcript data-saves-files (answered Saves) and
// data-retries-files (answered Try again).
(() => {
  const by = (id) => document.getElementById(id);
  const composer = by('composer'), field = by('composer-field'), sendButton = by('composer-send'), rows = by('chat-rows'), note = by('composer-note');
  const attachButton = by('composer-attach'), conversation = by('conversation'), transcript = by('transcript');
  if (!composer || !field || !sendButton || !rows) return;
  const say = (text) => { if (note) { note.hidden = text === ''; note.textContent = text; } };
  const told = Object.freeze({ unsupported: "Can't send to this chat.", failed: "Couldn't send. Your message is still here. Try again.", sent: '' });
  const toldFile = Object.freeze({ 'too-large': 'This file is too large. Attachments can be up to 100 MB.', unsupported: "Can't send attachments to this chat.",
    failed: "Couldn't send the attachment. Select Send to try again.", unavailable: "Couldn't add the file now. If attachments are waiting, select Send to retry them first.", other: "Couldn't send the attachment. Try again." });
  const toldSave = "Couldn't save the file. Try again.", toldSending = 'Sending the attachment…';
  const grow = () => { if (field.style) { field.style.height = ''; if (field.scrollHeight > 0) field.style.height = `${field.scrollHeight}px`; } };
  // Without the bridge nothing can be sent or saved: the field only grows with its lines and Send stays disabled.
  const bridge = window.msgr;
  if (!bridge) { field.addEventListener('input', grow); return; }
  const saveAfterMs = 400, chunkBytes = 3 * 1024 * 1024;
  const selectedRef = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true')?.dataset.ref ?? '';
  const chip = by('composer-quote');
  const quoteFor = (to) => (chip && !chip.hidden && chip.dataset.quoteChat === to ? String(chip.dataset.quoteRef ?? '') : '');
  let ref = '', composing = false, sending = false, timer = null, pending = null, edits = 0, sends = 0, saves = 0, loads = 0, typingIn = '';
  // Attachments: the files waiting their turn, whether one is in flight, and the staged refs of failed uploads ({ref, chat}).
  let queue = [], attaching = false, retries = [], attachments = 0, fileSaves = 0, fileRetries = 0;
  const retryable = () => retries.some((r) => r.chat === ref);
  const update = () => {
    sendButton.disabled = sending || attaching || ref === '' || (field.value.trim() === '' && !retryable());
    if (attachButton) attachButton.disabled = ref === '' || attaching;
  };
  // Repeated active reports for the same chat are coalesced: at most one per typingReportMs, the last change in a window
  // reported when it closes, so the main process's 5 s idle stop is still re-armed by continued typing (at most this late)
  // while a burst of keystrokes costs one typing.set, not one chat-list derive per character.
  const typingReportMs = 1000;
  let typingTimer = null, typingDirty = false;
  /** Reports this composer's typing state for chat `to` (an inactive report only for the chat last reported active). */
  const reportTyping = (to, active) => {
    if (to === '' || (!active && typingIn !== to)) return;
    if (active && typingIn === to && typingTimer !== null) { typingDirty = true; return; }
    if (typingTimer !== null) { clearTimeout(typingTimer); typingTimer = null; }
    typingDirty = false;
    typingIn = active ? to : '';
    void bridge.invoke('typing.set', { ref: to, active }).catch(() => null);
    if (active) typingTimer = setTimeout(() => { typingTimer = null; if (typingDirty && typingIn === to) reportTyping(to, true); }, typingReportMs);
  };
  /** Saves the pending draft now (a chat switch, a send) or after the pause. */
  const save = () => {
    if (timer !== null) { clearTimeout(timer); timer = null; }
    const p = pending; pending = null;
    if (p === null) return Promise.resolve();
    return bridge.invoke('drafts.set', p).catch(() => null).then(() => { composer.dataset.saves = String(++saves); });
  };
  const schedule = () => {
    if (ref === '') return;
    pending = { ref, text: field.value };
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void save(); }, saveAfterMs);
  };
  /** Opens `next` in the composer: the previous chat's draft is saved first, then this chat's is restored. */
  const open = (next) => {
    if (next === ref) return;
    void save();
    reportTyping(ref, false);
    ref = next; field.value = ''; grow(); update(); say(''); composer.dataset.state = 'idle';
    if (next === '') return;
    const mine = ++loads, typed = edits;
    void bridge.invoke('drafts.get', { ref: next }).catch(() => null).then((d) => {
      if (mine !== loads || ref !== next) return;
      if (edits === typed && d && d.found === true && typeof d.text === 'string') { field.value = d.text; grow(); update(); }
      composer.dataset.draft = next;
    });
  };
  const send = async () => {
    // Every failed upload of this chat is retried first (one at a time, queued); text in the field is then sent as well.
    if (!sending && ref !== '' && retryable()) {
      const chat = ref, mine = retries.filter((r) => r.chat === chat);
      retries = retries.filter((r) => r.chat !== chat);
      for (const r of mine) run(() => attach(chat, () => sendStaged(r.ref, chat)));
    }
    const text = field.value, to = ref, typed = edits;
    if (sending || to === '' || text.trim() === '') return;
    sending = true; update(); say(''); composer.dataset.state = 'sending';
    // The draft is cleared by the send in the main process: a pending save must not write it back.
    if (timer !== null) { clearTimeout(timer); timer = null; } pending = null;
    // MSGR-14.4-DESKTOP: the quote quote.js shows for THIS chat (its opaque message ref; '' = none) goes with the send.
    const quoteRef = quoteFor(to);
    const answer = await bridge.invoke('messages.send', { ref: to, text, quoteRef }).catch(() => null);
    sending = false;
    const taken = answer !== null && answer.sent === true;
    if (taken) reportTyping(to, false);
    // A taken send used its quote: the chip is cancelled, unless another quote was picked meanwhile (that one stays).
    if (taken && quoteRef !== '' && quoteFor(to) === quoteRef) by('composer-quote-cancel')?.click();
    // Typing may have gone on while the send was in flight: only the sent prefix is removed (an edit that was not a pure
    // append is left as it is), and the pending draft is re-saved as what remains, never the sent text.
    if (taken && ref === to) {
      if (field.value === text) field.value = '';
      else if (field.value.startsWith(text)) field.value = field.value.slice(text.length);
      grow();
      if (edits !== typed || pending !== null || timer !== null) schedule();
    } else if (!taken && ref === to) schedule();
    const state = taken ? 'sent' : answer && answer.state === 'unsupported' ? 'unsupported' : 'failed';
    // Said only while this chat is still the open one: a late answer never speaks over another chat.
    if (ref === to) say(told[state]);
    composer.dataset.state = state;
    composer.dataset.sends = String(++sends);
    update();
  };
  // Attachments. Each runs alone (attaching), its answer said only while its chat is still open.
  /** Runs an attachment job now, or after the one in flight (in order). */
  const run = (job) => { if (attaching) queue.push(job); else void job(); };
  const sendStaged = (staged, chat) => bridge.invoke('attachments.send', { ref: staged, chatRef: chat, caption: '' }).then((a) => ({ ...a, staged })).catch(() => null);
  const attach = async (chat, run) => {
    // Visible at once (a dropped or pasted file is confirmed as taken): Send and Add attachment are disabled meanwhile.
    attaching = true; update(); if (ref === chat) say(toldSending); composer.dataset.attachState = 'sending';
    let answer = null;
    try { answer = await run(); } catch { answer = null; } finally { attaching = false; }
    const state = answer && typeof answer.state === 'string' ? answer.state : 'other';
    if (state === 'failed' && answer.staged) retries.push({ ref: answer.staged, chat });
    // A failed upload with no staged ref (the picker's) left nothing for Send to retry, so it is not told to select Send.
    const told = state === 'failed' && !answer.staged ? 'other' : state;
    if (ref === chat) say(answer && answer.sent === true ? '' : state === 'cancelled' ? '' : toldFile[told] ?? toldFile.other);
    composer.dataset.attachState = state; composer.dataset.attachments = String(++attachments);
    update();
    const next = queue.shift();
    if (next) void next();
  };
  /** FileReader (the renderer's only file access): one slice as standard base64. */
  const slice = (blob) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => { const url = String(reader.result); resolve(url.slice(url.indexOf(',') + 1)); };
    reader.onerror = () => reject(new Error('read failed'));
    reader.readAsDataURL(blob);
  });
  const relay = async (file, chat) => {
    const begun = await bridge.invoke('attachments.begin', { name: String(file.name ?? ''), type: String(file.type ?? ''), size: Number(file.size) });
    if (!begun || begun.state !== 'open') return begun;
    for (let at = 0; at < file.size; at += chunkBytes) await bridge.invoke('attachments.append', { ref: begun.ref, bytes: await slice(file.slice(at, at + chunkBytes)) });
    return sendStaged(begun.ref, chat);
  };
  const enqueue = (files) => {
    const chat = ref;
    if (chat === '') return;
    for (const file of files) run(() => attach(chat, () => relay(file, chat)));
  };
  if (attachButton) attachButton.addEventListener('click', () => { const chat = ref; if (chat !== '' && !attaching) void attach(chat, () => bridge.invoke('attachments.pick', { chatRef: chat, caption: '' })); });
  const hasFiles = (event) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
  // A file dragged anywhere never navigates the window; one dropped on the open conversation is sent to it.
  document.addEventListener('dragover', (event) => { if (hasFiles(event)) { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = ref !== '' && conversation?.contains(event.target) ? 'copy' : 'none'; } });
  document.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (conversation && conversation.contains(event.target)) enqueue(Array.from(event.dataTransfer.files ?? []));
  });
  field.addEventListener('paste', (event) => {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault(); enqueue(files);
  });
  // The transcript row's explicit Save and Try again (search.js renders them; the message is named by its opaque ref).
  if (transcript) transcript.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]'), row = button?.closest('[data-message-ref]');
    if (!button || !row || button.disabled) return;
    const messageRef = row.dataset.messageRef;
    if (button.dataset.action === 'save') {
      button.disabled = true;
      // A rejected Save (the file could not be opened, written or marked) is said; a Cancel or a saved file says nothing.
      void bridge.invoke('attachments.save', { messageRef }).then(() => true, () => false).then((ok) => {
        button.disabled = false; if (!ok) say(toldSave); transcript.dataset.savesFiles = String(++fileSaves);
      });
    } else if (button.dataset.action === 'retry') {
      button.disabled = true;
      void bridge.invoke('attachments.retry', { messageRef }).catch(() => null).then(() => { button.disabled = false; transcript.dataset.retriesFiles = String(++fileRetries); });
    }
  });
  field.addEventListener('compositionstart', () => { composing = true; });
  field.addEventListener('compositionend', () => { composing = false; });
  field.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    if (composing || event.isComposing === true || event.keyCode === 229) return;
    event.preventDefault();
    void send();
  });
  field.addEventListener('input', () => { edits++; grow(); update(); schedule(); reportTyping(ref, field.value.trim() !== ''); });
  sendButton.addEventListener('click', () => { void send(); });
  // After ui.js (and search.js) handled the click, the selected row names the open chat.
  rows.addEventListener('click', () => open(selectedRef()));
  open(selectedRef());
})();
