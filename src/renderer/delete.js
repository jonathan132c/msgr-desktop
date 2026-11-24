'use strict';
// Delete for me (MSGR-14.7-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global, loaded last.
// Every row of the open #transcript carries search.js's Delete for me action (button.msg-delete, data-action delete); the
// message menus' Delete for me items (compose.js #message-menu-delete, quote.js #quote-menu-delete) hand their row to that same
// action. Either way ONE modal confirm opens (#message-delete-confirm, focus on Cancel): Cancel, Escape or an untrusted click
// on Delete invokes NOTHING and gives focus back to the action it was opened from; only a TRUSTED Delete click invokes
// messages.delete ONCE, by the open chat's row ref and the row's opaque message ref (the main process re-derives both and
// refuses the whole call on any doubt). The bubble leaves on search.js's next re-derive (the transcript's revision moved),
// so focus goes to the composer field, never to a removed node. A delete that did not happen is said in #composer-note
// (role=status); a done one is said there too, once. A Delete action kept in a multi-chat preview column is inert
// (multichat.js) and opens nothing here: only a row that is a direct child of #transcript can be asked about.
// Signals (attributes only): #message-delete-confirm data-state open | closed, data-answer cancelled | deleted | unsupported |
// failed, data-answers (answered deletes).
(() => {
  const by = (id) => document.getElementById(id);
  const transcript = by('transcript'), rows = by('chat-rows'), box = by('message-delete-confirm'), cancel = by('message-delete-cancel');
  const ok = by('message-delete-ok'), note = by('composer-note'), field = by('composer-field');
  // MSGR-11.112-DESKTOP nit 6: Note to Self has no other people, so its confirm shows the markup's second copy (without "The
  // other people in the chat keep their copy."), chosen by the open chat row's data-kind (chats.js); text stays markup-owned.
  const copy = by('message-delete-copy'), selfCopy = by('message-delete-copy-self');
  const bridge = window.msgr;
  if (!bridge || !transcript || !rows || !box || !cancel || !ok) return;
  const told = Object.freeze({ deleted: 'Message deleted for you.', unsupported: "This message can't be deleted.", failed: "Couldn't delete the message. Try again." });
  const say = (text) => { if (note) { note.hidden = text === ''; note.textContent = text; } };
  const selected = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true') ?? null;
  // The message being asked about ({chat, messageRef, opener}), or null; answered deletes.
  let asking = null, answers = 0;
  const open = (button) => {
    const row = button.parentNode, chat = selected();
    if (asking !== null || !row || row.parentNode !== transcript || !row.dataset.messageRef || !chat || !chat.dataset.ref) return;
    asking = { chat: chat.dataset.ref, messageRef: row.dataset.messageRef, opener: button };
    button.setAttribute('aria-expanded', 'true');
    const self = chat.dataset.kind === 'noteToSelf' && selfCopy !== null;
    if (copy) copy.hidden = self;
    if (selfCopy) selfCopy.hidden = !self;
    box.setAttribute('aria-describedby', self ? 'message-delete-copy-self' : 'message-delete-copy');
    box.hidden = false; box.dataset.state = 'open'; cancel.focus();
  };
  const close = (restore) => {
    const opener = asking?.opener ?? null;
    asking = null; box.hidden = true; box.dataset.state = 'closed';
    if (opener) { opener.setAttribute('aria-expanded', 'false'); if (restore) opener.focus(); }
  };
  const dismiss = () => { if (asking === null) return; close(true); box.dataset.answer = 'cancelled'; };
  // The row's own action (a click, or Enter / Space on the focused button, which the platform turns into a click).
  transcript.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (button && button.dataset.action === 'delete') open(button);
  });
  cancel.addEventListener('click', dismiss);
  // As the folder confirm: only Escape and Tab are handled; Enter / Space activate the focused button natively (a trusted click).
  box.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); dismiss(); return; }
    if (event.key === 'Tab') { event.preventDefault(); (event.target === cancel ? ok : cancel).focus(); }
  });
  ok.addEventListener('click', async (event) => {
    if (event.isTrusted !== true || asking === null) return; // a script-made click deletes nothing
    const { chat, messageRef } = asking;
    close(false); field?.focus();
    const answer = await bridge.invoke('messages.delete', { ref: chat, messageRef }).catch(() => null);
    const state = answer && answer.deleted === true ? 'deleted' : answer && answer.state === 'unsupported' ? 'unsupported' : 'failed';
    // Said only while that chat is still the open one: a late answer never speaks over another chat.
    if (selected()?.dataset.ref === chat) say(told[state]);
    box.dataset.answer = state; box.dataset.answers = String(++answers);
  });
})();
