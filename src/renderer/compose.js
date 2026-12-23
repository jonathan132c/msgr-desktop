'use strict';
// The composer (MSGR-14.1-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global. Its only
// authority is window.msgr.invoke over messages.send / drafts.get / drafts.set; it names a chat only by the opaque row ref
// of the selected chat row (#chat-rows, as search.js does), which the main process re-derives. It never stores, logs or
// sends the text anywhere else.
//   - MSGR-13.9-DESKTOP: Enter, Shift+Enter and Up in an empty composer are rows of shortcuts.js's table (owner compose.js; the code below is unchanged).
//   - Enter sends; Shift+Enter is left to the field (a new line). While an IME composition is open (compositionstart ..
//     compositionend, or a keydown the platform marks isComposing / keyCode 229) Enter only commits the composition: nothing
//     is sent and the composed text is kept. Send does the same as Enter.
//   - MSGR-14.25-DESKTOP: Enter clears the field AT ONCE (the sent text kept aside) and the field stays open for typing and
//     further sends while a send is unanswered (no in-flight block for a text). The send is signalled to search.js, the
//     transcript's owner, as a `msgr-send` CustomEvent on #transcript (detail {phase start | taken | failed, id, chatRef, text
//     on start, messageRef on taken}), so the own bubble shows optimistically at the keypress, before messages.send answers
//     (and so before the relay acknowledges it). Re-derivation keeps it sending until main records the relay's ack. A
//     send that did not go restores its text into the field AHEAD of anything typed since (into that chat's draft when
//     another chat is open, into the kept draft while an edit is open) and its bubble is removed. Text typed during a send
//     becomes the draft; the sent text is never saved back as one.
//   - Each chat keeps its draft: opening a chat restores drafts.get (unless typing already started), and every change is
//     saved by drafts.set after a short pause, at once when another chat opens.
//   - The field grows with its content up to workspace.css's max-height, then scrolls; MSGR-11.79-DESKTOP: it is re-measured
//     when its width changes too (a ResizeObserver; a rewrap changes the lines).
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
//     messages.send `quoteRef` (its opaque message ref, '' without one); once that send was taken the chip is cleared (data-state cleared, focus untouched)
//     (a quote picked while it was in flight stays for the next one). The main process re-derives the quote.
// MSGR-15.2-DESKTOP: a send answered `held` (taken; kept unsent while a previously verified contact's changed safety number
// awaits Accept) clears the field like a taken send and says so in #composer-note; so do a held attachment (data-attach-state
// held) and a held edit (edit mode ends, data-state held). A held GROUP text says that a member's number changed and that it
// is accepted in that member's own chat (a group's Details has no safety number).
// Signals (attributes only): #composer data-state idle | sending | sent | held | failed | unsupported, data-sends (answered
// sends), data-draft (the ref whose draft was restored) and data-saves (answered draft saves).
// MSGR-14.10-DESKTOP attachments (attachments.* channels): Add attachment (#composer-attach, the artboard's 48 px button)
// asks the MAIN process to show the OS picker (attachments.pick: no path ever reaches this page); a file dropped on the
// conversation or pasted into the field is read here with FileReader only (the renderer has no file or network authority)
// and relayed in 3 MiB base64 chunks (attachments.begin / append, sealed at once in the main process), then sent
// (attachments.send) to the open chat. One file at a time, in order. A refused or failed one is said in #composer-note
// (too large, can't send here, couldn't send, no room while failed uploads wait); while one is relayed and uploaded the note
// says "Sending the attachment…" (data-attach-state sending); every failed upload keeps its staged ref (per chat), and Send retries each of
// that chat's failed uploads, also when the field holds text (which is then sent as well), so none is left silently unsent.
// MSGR-14.21-DESKTOP: when a file cannot be added while failed uploads wait in another chat, the note directs the user back
// to that chat to retry them, then add the refused file again. Send here can retry only this chat's failed uploads.
// The transcript row's Save (attachments.save: the OS save dialog in the main process) and Try again (attachments.retry)
// are handled here by delegation on #transcript; each button is usable again once its call is answered (a retry that fails
// straight back into the same state keeps a working Try again); a Save that fails (rejected in the main process) is said in
// #composer-note, a Cancel or a saved file says nothing. Signals: #composer data-attach-state (the last answered
// attachment state) and data-attachments (answered attachment sends); #transcript data-saves-files (answered Saves) and
// data-retries-files (answered Try again). MSGR-14.20-DESKTOP: an image the main process refused to send unsanitized
// (image-unsupported | image-malformed | image-too-large) is said in #composer-note too; nothing about it is retried.
// MSGR-14.6-DESKTOP edit (messages.edit): an own bubble search.js marks data-editable (own, under 24 h) opens #message-menu
// (Edit) by a trusted right-click or press-and-hold on the bubble, or from its separate menu trigger (button.msg-actions:
// a trusted click, Enter / Space or Shift+F10 / ContextMenu; its aria-expanded follows the menu; Escape / Tab close it,
// Escape with focus back on the trigger); the bubble itself stays plain content; ArrowUp in an EMPTY field edits the newest editable own message (never a peer's: only own
// bubbles carry the flag). Edit mode puts the message's text in the field, Send reads Save, Cancel shows: Enter / Save
// invokes messages.edit ONCE by the open chat's row ref and the bubble's opaque message ref (the main process re-derives
// both and refuses another sender's message), and only a taken edit (queued / waiting) leaves edit mode; Escape / Cancel
// or opening another chat invokes NOTHING and puts the prior draft back. While editing nothing is saved as the draft and no
// typing is reported. A refused edit is said in #composer-note (too old: the 24 h window; can't edit here; couldn't save).
// Signals: #composer data-mode compose | edit, data-state edited | expired | unsupported | failed and data-edits (answered
// edits); #message-menu data-state open-context | open-hold | open-key | open-click | closed. MSGR-14.7-DESKTOP: the menu's second
// item, Delete for me (#message-menu-delete, arrows / Home / End move between the two), on a trusted click closes the menu and
// hands the row to its own Delete action (search.js button.msg-delete), whose confirm delete.js shows; nothing is invoked here.
(() => {
  const by = (id) => document.getElementById(id);
  const composer = by('composer'), field = by('composer-field'), sendButton = by('composer-send'), rows = by('chat-rows'), note = by('composer-note');
  const attachButton = by('composer-attach'), videoButton = by('composer-video'), conversation = by('conversation'), transcript = by('transcript');
  if (!composer || !field || !sendButton || !rows) return;
  const say = (text) => { if (note) { note.hidden = text === ''; note.textContent = text; } };
  // MSGR-15.2-DESKTOP `held`: taken, but kept unsent until the changed safety number is accepted (Details).
  // MSGR-11.79-DESKTOP: `unsupported` also says the text was kept (restore() puts it back; main refuses before writing anything).
  const told = Object.freeze({ unsupported: "Can't send to this chat. Your message is still here.", failed: "Couldn't send. Your message is still here. Try again.", sent: '',
    held: 'Not sent yet: the safety number with this contact changed. Review and accept it in Details to send.',
    // A group's Details has no safety number (safety.js is direct-only): the member's own chat is where it is accepted.
    heldGroup: "Not sent yet: the safety number of someone in this group changed. Open your chat with them and accept it in that chat's Details to send." });
  const toldFile = Object.freeze({ 'too-large': 'This file is too large. Attachments can be up to 100 MB.', unsupported: "Can't send attachments to this chat.",
    failed: "Couldn't send the attachment. Select Send to try again.", unavailable: "Couldn't add the file now. If attachments are waiting, select Send to retry them first.", other: "Couldn't send the attachment. Try again.",
    unavailableOtherChat: "Couldn't add the file now. Attachments are waiting in another chat. Return to that chat to retry them, then add this file again.",
    // MSGR-14.20-DESKTOP: an image is sent only once its hidden details (location, camera) were removed; these never went.
    'image-unsupported': "This image type can't be sent yet: its hidden details (like location) can't be removed. Send a JPEG or PNG instead.",
    'image-malformed': "This image couldn't be checked for hidden details (like location), so it wasn't sent.",
    'image-too-large': "This image is too large to remove its hidden details (like location). Images can be up to 32 MB.",
    // MSGR-15.2-DESKTOP: taken, kept unsent until the changed safety number is accepted.
    held: 'Attachment not sent yet: the safety number with this contact changed. Review and accept it in Details to send.',
    // MSGR-6.13-DESKTOP: a group attachment can be held too; as for a group text, the member's own chat is where it is accepted.
    heldGroup: "Attachment not sent yet: the safety number of someone in this group changed. Open your chat with them and accept it in that chat's Details to send." });
  const toldSave = "Couldn't save the file. Try again.", toldSending = 'Sending the attachment…';
  const grow = () => { if (field.style) { field.style.height = ''; if (field.scrollHeight > 0) field.style.height = `${field.scrollHeight}px`; } };
  // MSGR-11.79-DESKTOP: a change of the field's WIDTH (window resize, details panel, columns) rewraps its text, so its height is
  // re-derived then too; a height-only change (grow()'s own write) re-runs nothing.
  let grownWidth = null;
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => { if (field.clientWidth !== grownWidth) { grownWidth = field.clientWidth; grow(); } }).observe(field);
  // Without the bridge nothing can be sent or saved: the field only grows with its lines and Send stays disabled.
  const bridge = window.msgr;
  if (!bridge) { field.addEventListener('input', grow); return; }
  const saveAfterMs = 400, chunkBytes = 3 * 1024 * 1024;
  const selectedRef = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true')?.dataset.ref ?? '';
  /** The listed row `to`'s kind (chats.js data-kind: direct | group | noteToSelf), '' when not listed. */
  const kindOf = (to) => Array.from(rows.children).find((r) => r.dataset.ref === to)?.dataset.kind ?? '';
  const chip = by('composer-quote');
  const quoteFor = (to) => (chip && !chip.hidden && chip.dataset.quoteChat === to ? String(chip.dataset.quoteRef ?? '') : '');
  /** The taken send used its quote: the chip is CLEARED (not the user's Cancel), and focus stays wherever the user moved it.
   * MSGR-11.89-DESKTOP: quote.js's #quote-live is emptied silently too, so replying to the same message again is said again. */
  const clearQuote = () => {
    for (const id of ['composer-quote-author', 'composer-quote-text', 'quote-live']) { const n = by(id); if (n) n.textContent = ''; }
    chip.hidden = true; chip.dataset.quoteRef = ''; chip.dataset.quoteChat = ''; chip.dataset.state = 'cleared';
  };
  // `sending`: an EDIT is in flight (a text send never blocks the field, MSGR-14.25-DESKTOP); `sendIds` numbers text sends.
  let ref = '', composing = false, sending = false, timer = null, pending = null, edits = 0, sends = 0, saves = 0, saving = 0, loads = 0, typingIn = '', sendIds = 0;
  // Only while text sends are unanswered: their chat's latest compose draft, including after a switch or during an edit.
  // A late send clears main's draft; restore the latest local text afterward, never that send's text or an edit's wording.
  const sendingDrafts = new Map();
  const rememberDraft = (chat, text) => {
    const d = sendingDrafts.get(chat);
    if (d && d.text !== text) { d.text = text; d.dirty = true; }
  };
  // Attachments: the files waiting their turn, whether one is in flight, and the staged refs of failed uploads ({ref, chat}).
  let queue = [], attaching = false, retries = [], attachments = 0, fileSaves = 0, fileRetries = 0;
  // MSGR-14.6-DESKTOP: the edit in progress ({chat, messageRef, draft: the field's text before editing}), or null.
  let editing = null, editAnswers = 0;
  const cancelButton = by('composer-cancel');
  const retryable = () => retries.some((r) => r.chat === ref);
  const update = () => {
    sendButton.disabled = editing !== null ? sending || field.value.trim() === '' : attaching || ref === '' || (field.value.trim() === '' && !retryable());
    if (attachButton) attachButton.disabled = ref === '' || attaching || editing !== null;
    if (videoButton) videoButton.disabled = ref === '' || attaching || editing !== null;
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
  const writeDraft = (p) => {
    // preview.js waits for earlier saves before persisting an explicit Generate snapshot. This matters even when that
    // snapshot equals the old saved value: Messages.saveDraft() may otherwise answer before an older write completes.
    composer.dataset.saving = String(++saving);
    return bridge.invoke('drafts.set', p).catch(() => null).then(() => { composer.dataset.saves = String(++saves); composer.dataset.saving = String(--saving); });
  };
  /** Saves the pending draft now (a chat switch, a send) or after the pause. */
  const save = () => {
    if (timer !== null) { clearTimeout(timer); timer = null; }
    const p = pending; pending = null;
    return p === null ? Promise.resolve() : writeDraft(p);
  };
  const schedule = () => {
    if (ref === '') return;
    rememberDraft(ref, field.value);
    pending = { ref, text: field.value };
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void save(); }, saveAfterMs);
  };
  /** Opens `next` in the composer: the previous chat's draft is saved first, then this chat's is restored. */
  const open = (next) => {
    if (next === ref) return;
    rememberDraft(ref, editing === null ? field.value : editing.draft);
    // An edit is dropped with its chat (nothing sent); the chat's draft was saved when the edit began.
    if (editing !== null) { editing = null; leaveEditMode(); }
    void save();
    reportTyping(ref, false);
    const local = sendingDrafts.get(next);
    ref = next; field.value = local?.text ?? ''; grow(); update(); say(''); composer.dataset.state = 'idle';
    if (next === '') return;
    const mine = ++loads, typed = edits;
    void bridge.invoke('drafts.get', { ref: next }).catch(() => null).then((d) => {
      if (mine !== loads || ref !== next) return;
      if (edits === typed && (local || (d && d.found === true && typeof d.text === 'string'))) { field.value = local ? local.text : d.text; grow(); update(); }
      composer.dataset.draft = next;
    });
  };
  /** MSGR-14.25-DESKTOP: tells search.js (the transcript's owner) about a text send; no authority crosses (DOM only). */
  const signal = (detail) => {
    if (transcript && typeof transcript.dispatchEvent === 'function' && typeof CustomEvent === 'function') transcript.dispatchEvent(new CustomEvent('msgr-send', { detail }));
  };
  /** MSGR-14.25-DESKTOP: a send that did not go puts its text back AHEAD of anything typed since: into the field (saved as the
   * draft), into the kept draft while an edit is open, or, when another chat is open now, into that chat's saved draft. */
  const restore = (to, text) => {
    if (editing !== null && editing.chat === to) { editing.draft = text + editing.draft; rememberDraft(to, editing.draft); void writeDraft({ ref: to, text: editing.draft }); return; }
    // Restoration is a local edit too: a draft read started on a rapid reopen must not overwrite the recovered text.
    if (ref === to) { edits++; field.value = text + field.value; grow(); schedule(); return; }
    const local = sendingDrafts.get(to);
    if (local) { rememberDraft(to, text + local.text); void writeDraft({ ref: to, text: local.text }); return; }
    void bridge.invoke('drafts.get', { ref: to }).catch(() => null)
      .then((d) => bridge.invoke('drafts.set', { ref: to, text: text + (d && d.found === true && typeof d.text === 'string' ? d.text : '') })).catch(() => null);
  };
  const send = async () => {
    if (editing !== null) { await saveEdit(); return; }
    // Every failed upload of this chat is retried first (one at a time, queued); text in the field is then sent as well.
    if (!sending && ref !== '' && retryable()) {
      const chat = ref, mine = retries.filter((r) => r.chat === chat);
      retries = retries.filter((r) => r.chat !== chat);
      for (const r of mine) run(() => attach(chat, () => sendStaged(r.ref, chat)));
    }
    const text = field.value, to = ref, typed = edits;
    if (to === '' || text.trim() === '') return;
    say(''); composer.dataset.state = 'sending';
    // The draft is cleared by the send in the main process: a pending save must not write it back.
    if (timer !== null) { clearTimeout(timer); timer = null; } pending = null;
    // MSGR-14.4-DESKTOP: the quote quote.js shows for THIS chat (its opaque message ref; '' = none) goes with the send.
    const quoteRef = quoteFor(to), id = String(++sendIds);
    const draft = sendingDrafts.get(to) ?? { text: '', dirty: false, sends: 0 };
    sendingDrafts.set(to, draft); draft.sends++; rememberDraft(to, '');
    // MSGR-14.25-DESKTOP: the bubble first (search.js inserts it now), then the field is free again: cleared, its text sent.
    signal({ phase: 'start', id, chatRef: to, text });
    field.value = ''; grow(); reportTyping(to, false); update();
    const answer = await bridge.invoke('messages.send', { ref: to, text, quoteRef }).catch(() => null);
    const taken = answer !== null && answer.sent === true;
    // A taken send used its quote: the chip is cleared, unless another quote was picked meanwhile (that one stays).
    if (taken && quoteRef !== '' && quoteFor(to) === quoteRef) clearQuote();
    signal(taken ? { phase: 'taken', id, chatRef: to, messageRef: typeof answer.messageRef === 'string' ? answer.messageRef : '' } : { phase: 'failed', id, chatRef: to });
    // Typed during the send: saved again as the draft (the send cleared the main process's copy), never the sent text.
    if (taken && ref === to && editing === null && edits !== typed) schedule();
    else if (taken && draft.dirty) void writeDraft({ ref: to, text: draft.text });
    if (!taken) restore(to, text);
    if (--draft.sends === 0) sendingDrafts.delete(to);
    const state = taken ? (answer.state === 'held' ? 'held' : 'sent') : answer && answer.state === 'unsupported' ? 'unsupported' : 'failed';
    // Said only while this chat is still the open one: a late answer never speaks over another chat.
    if (ref === to) say(state === 'held' && kindOf(to) === 'group' ? told.heldGroup : told[state]);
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
    // MSGR-14.21-DESKTOP: unavailable while another chat holds retries cannot be fixed by Send here. Use the JOB's chat,
    // not the selection at answer time; the existing guard below keeps a late answer from speaking over another chat.
    const told = state === 'failed' && !answer.staged ? 'other'
      : state === 'unavailable' && retries.some((r) => r.chat !== chat) ? 'unavailableOtherChat' : state;
    // MSGR-15.2-DESKTOP: a held attachment was taken but is kept unsent, so it is said like a held text.
    if (ref === chat) say(state === 'held' ? (kindOf(chat) === 'group' ? toldFile.heldGroup : toldFile.held) : answer && answer.sent === true ? '' : state === 'cancelled' ? '' : toldFile[told] ?? toldFile.other);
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
    if (chat === '' || editing !== null) return;
    for (const file of files) run(() => attach(chat, () => relay(file, chat)));
  };
  videoButton?.addEventListener('click', (event) => {
    const chat = ref;
    if (event.isTrusted === true && chat !== '' && !videoButton.disabled) {
      void attach(chat, () => bridge.invoke('attachments.pickVideo', { chatRef: chat }));
    }
  });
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
  // MSGR-14.6-DESKTOP: editing an own message.
  const toldEdit = Object.freeze({ expired: "This message can't be edited any more. Messages can be edited for 24 hours.", unsupported: "Can't edit messages in this chat.",
    failed: "Couldn't save the edit. Your text is still here. Try again.", held: 'Edit not sent yet: the safety number with this contact changed. Review and accept it in Details to send.', editing: 'Editing your message. Press Escape to cancel.' });
  // MSGR-14.7-DESKTOP: the menu's second item, Delete for me, hands the row to its Delete action (delete.js confirms first).
  const menu = by('message-menu'), menuEdit = by('message-menu-edit'), menuDelete = by('message-menu-delete');
  const menuItems = [menuEdit, menuDelete].filter((n) => n !== null);
  let menuAt = 0;
  const focusItem = (i) => { menuAt = (i + menuItems.length) % menuItems.length; menuItems[menuAt]?.focus(); };
  /** The own bubble (a direct child of #transcript) `node` is in, or null. */
  const ownBubble = (node) => { const row = node?.closest?.('[data-message-ref]') ?? null; return row && transcript && row.parentNode === transcript && row.className === 'msg-own' ? row : null; };
  const editable = (row) => row !== null && row.dataset.editable === 'true';
  function leaveEditMode() { composer.dataset.mode = 'compose'; sendButton.textContent = 'Send'; if (cancelButton) cancelButton.hidden = true; update(); }
  /** Starts (or re-targets) an edit of `row` in the open chat: its text in the field; the draft kept to come back to. */
  const beginEdit = (row) => {
    if (!editable(row) || ref === '' || sending) return false;
    if (editing === null) { void save(); reportTyping(ref, false); editing = { chat: ref, messageRef: row.dataset.messageRef, draft: field.value }; }
    else editing.messageRef = row.dataset.messageRef;
    // The bubble's text, after a leading link-preview card (preview.js, MSGR-11.103-DESKTOP) and quote block (MSGR-11.89-DESKTOP).
    field.value = Array.from(row.children).find((c) => c.className !== 'msg-preview' && c.className !== 'msg-quote')?.textContent ?? ''; grow();
    composer.dataset.mode = 'edit'; sendButton.textContent = 'Save'; if (cancelButton) cancelButton.hidden = false;
    say(toldEdit.editing); field.focus(); update();
    return true;
  };
  /** Cancel: nothing is invoked; the field gets the draft back. */
  const cancelEdit = () => {
    if (editing === null) return;
    const draft = editing.draft; editing = null;
    field.value = draft; grow(); say(''); leaveEditMode(); field.focus();
  };
  async function saveEdit() {
    const e = editing, text = field.value;
    if (e === null || sending || text.trim() === '') return;
    sending = true; update(); composer.dataset.state = 'sending';
    const answer = await bridge.invoke('messages.edit', { ref: e.chat, messageRef: e.messageRef, text }).catch(() => null);
    sending = false;
    // MSGR-15.2-DESKTOP: a held edit is taken (edit mode ends) but is told, like a held text.
    const state = answer && answer.edited === true ? (answer.state === 'held' ? 'held' : 'edited') : answer && (answer.state === 'expired' || answer.state === 'unsupported') ? answer.state : 'failed';
    // Only the edit still in progress in the chat still open is finished or told (a late answer never speaks over another chat).
    if (editing === e && ref === e.chat) {
      if (state === 'edited' || state === 'held') { editing = null; field.value = e.draft; grow(); say(state === 'held' ? toldEdit.held : ''); leaveEditMode(); } else say(toldEdit[state]);
    }
    composer.dataset.state = state; composer.dataset.edits = String(++editAnswers);
    update();
  }
  // The message menu: one item (Edit), opened only by the user's own action on an editable own bubble.
  let menuRow = null, hold = null, held = false;
  const holdMs = 500;
  const cancelHold = () => { if (hold !== null) { clearTimeout(hold); hold = null; } };
  /** The bubble's menu trigger (search.js's trailing button.msg-actions), or null. */
  const actionsOf = (row) => (row ? Array.from(row.children).find((c) => c.className === 'msg-actions') ?? null : null);
  // MSGR-11.85-DESKTOP: search.js's re-derive can end the open menu's row editability (24 h passed: data-editable deleted, the
  // trigger removed) or drop the row; the menu then closes and focus, which sat in it, goes to the composer field (the trigger
  // it would return to is gone), so Edit never silently does nothing with focus lost.
  const lapsed = typeof MutationObserver === 'function' ? new MutationObserver(() => {
    if (menuRow === null || (editable(menuRow) && menuRow.parentNode === transcript)) return;
    const at = document.activeElement, had = menuItems.includes(at) || menu.contains(at); closeMenu(false); if (had) field.focus();
  }) : null;
  const closeMenu = (restore) => {
    if (!menu || menu.hidden) return;
    lapsed?.disconnect();
    menu.hidden = true; menu.dataset.state = 'closed';
    const trigger = actionsOf(menuRow); menuRow = null;
    if (trigger) { trigger.setAttribute('aria-expanded', 'false'); if (restore) trigger.focus(); }
  };
  const openMenu = (row, how) => {
    if (!menu || !menuEdit || !editable(row) || ref === '') return;
    if (menuRow && menuRow !== row) actionsOf(menuRow)?.setAttribute('aria-expanded', 'false');
    menuRow = row; menu.hidden = false; menu.dataset.state = `open-${how}`; actionsOf(row)?.setAttribute('aria-expanded', 'true'); focusItem(0);
    if (lapsed) { lapsed.disconnect(); lapsed.observe(row, { childList: true, attributes: true, attributeFilter: ['data-editable'] }); lapsed.observe(transcript, { childList: true }); }
  };
  /** The own bubble whose menu trigger `node` is, or null. */
  const triggerRow = (node) => { const row = ownBubble(node); return row !== null && actionsOf(row) === node ? row : null; };
  if (transcript && menu && menuEdit) {
    transcript.addEventListener('contextmenu', (event) => {
      const row = ownBubble(event.target);
      if (event.isTrusted !== true || !editable(row)) return;
      event.preventDefault(); cancelHold(); openMenu(row, 'context');
    });
    transcript.addEventListener('pointerdown', (event) => {
      cancelHold(); held = false;
      const row = ownBubble(event.target);
      if (event.isTrusted !== true || !editable(row) || (event.button !== undefined && event.button !== 0)) return;
      hold = setTimeout(() => { hold = null; held = true; openMenu(row, 'hold'); }, holdMs);
    });
    for (const type of ['pointerup', 'pointerleave', 'pointercancel']) transcript.addEventListener(type, cancelHold);
    // The keyboard path is the trigger button's: Shift+F10 / ContextMenu, or Enter / Space (no held-key repeat); a trusted
    // click on it opens the menu too (the bubble's contextmenu and hold above stay the pointer paths).
    transcript.addEventListener('keydown', (event) => {
      const menuKey = event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey === true), press = (event.key === 'Enter' || event.key === ' ') && event.repeat !== true;
      if (!menuKey && !press) return;
      const row = triggerRow(event.target);
      if (event.isTrusted !== true || row === null || !editable(row)) return;
      event.preventDefault(); openMenu(row, 'key');
    });
    transcript.addEventListener('click', (event) => {
      const row = triggerRow(event.target);
      if (event.isTrusted !== true || row === null || !editable(row)) return;
      openMenu(row, 'click');
    });
    menu.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); closeMenu(true); return; }
      if (event.key === 'Tab') { closeMenu(false); return; }
      if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
        event.preventDefault(); focusItem(event.key === 'Home' ? 0 : event.key === 'End' ? -1 : menuAt + (event.key === 'ArrowDown' ? 1 : -1));
      }
    });
    menuEdit.addEventListener('click', () => {
      const row = menuRow; closeMenu(false);
      if (!row) return;
      if (row.parentNode === transcript && editable(row)) { beginEdit(row); return; }
      // MSGR-11.85-DESKTOP: the row stopped being editable before the observer above closed the menu: told, focus kept.
      if (row.parentNode === transcript) say(toldEdit.expired);
      field.focus();
    });
    if (menuDelete) menuDelete.addEventListener('click', (event) => {
      if (event.isTrusted !== true) return;
      const row = menuRow; closeMenu(false);
      if (row && row.parentNode === transcript) Array.from(row.children).find((c) => c.className === 'msg-delete')?.click();
    });
    // A press anywhere outside the open menu closes it; the release of a hold that opened it, and the click on the trigger
    // that opened it, do not.
    document.addEventListener('click', (event) => {
      if (held) { held = false; return; }
      if (menu.hidden || (menuRow !== null && event.target === actionsOf(menuRow))) return;
      for (let n = event.target; n; n = n.parentNode) if (n === menu) return;
      closeMenu(false);
    });
  }
  if (cancelButton) cancelButton.addEventListener('click', () => cancelEdit());
  field.addEventListener('compositionstart', () => { composing = true; });
  field.addEventListener('compositionend', () => { composing = false; });
  field.addEventListener('keydown', (event) => {
    if (composing || event.isComposing === true || event.keyCode === 229) return;
    if (event.key === 'Escape' && editing !== null) { event.preventDefault(); cancelEdit(); return; }
    // Up in an empty field: edit the newest message this account can still edit in the open chat (none: the key is the field's).
    if (event.key === 'ArrowUp' && editing === null && field.value === '' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && transcript) {
      const newest = Array.from(transcript.children).reverse().find((n) => n.className === 'msg-own' && n.dataset.editable === 'true');
      if (newest && beginEdit(newest)) event.preventDefault();
      return;
    }
    if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    void send();
  });
  field.addEventListener('input', () => {
    edits++; grow(); update();
    if (editing === null) { schedule(); reportTyping(ref, field.value.trim() !== ''); }
  });
  sendButton.addEventListener('click', () => { void send(); });
  // After ui.js (and search.js) handled the click, the selected row names the open chat.
  rows.addEventListener('click', () => open(selectedRef()));
  open(selectedRef());
})();
