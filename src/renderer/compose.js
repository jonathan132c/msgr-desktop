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
// Signals (attributes only): #composer data-state idle | sending | sent | failed | unsupported, data-sends (answered
// sends), data-draft (the ref whose draft was restored) and data-saves (answered draft saves).
(() => {
  const by = (id) => document.getElementById(id);
  const composer = by('composer'), field = by('composer-field'), sendButton = by('composer-send'), rows = by('chat-rows'), note = by('composer-note');
  if (!composer || !field || !sendButton || !rows) return;
  const say = (text) => { if (note) { note.hidden = text === ''; note.textContent = text; } };
  const told = Object.freeze({ unsupported: "Can't send to this chat.", failed: "Couldn't send. Your message is still here. Try again.", sent: '' });
  const grow = () => { if (field.style) { field.style.height = ''; if (field.scrollHeight > 0) field.style.height = `${field.scrollHeight}px`; } };
  // Without the bridge nothing can be sent or saved: the field only grows with its lines and Send stays disabled.
  const bridge = window.msgr;
  if (!bridge) { field.addEventListener('input', grow); return; }
  const saveAfterMs = 400;
  const selectedRef = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true')?.dataset.ref ?? '';
  let ref = '', composing = false, sending = false, timer = null, pending = null, edits = 0, sends = 0, saves = 0, loads = 0, typingIn = '';
  const update = () => { sendButton.disabled = sending || ref === '' || field.value.trim() === ''; };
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
    const text = field.value, to = ref, typed = edits;
    if (sending || to === '' || text.trim() === '') return;
    sending = true; update(); say(''); composer.dataset.state = 'sending';
    // The draft is cleared by the send in the main process: a pending save must not write it back.
    if (timer !== null) { clearTimeout(timer); timer = null; } pending = null;
    const answer = await bridge.invoke('messages.send', { ref: to, text }).catch(() => null);
    sending = false;
    const taken = answer !== null && answer.sent === true;
    if (taken) reportTyping(to, false);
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
