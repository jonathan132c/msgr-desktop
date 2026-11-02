'use strict';
// The typing indicator (MSGR-14.3-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global. Its
// only authority is window.msgr.invoke over typing.status, by the opaque row ref of the selected chat row (#chat-rows, as
// compose.js does), which the main process re-derives. It shows the Desktop.dc.html typing row (#typing: the shimmering
// "<Name> is typing" text and three bouncing dots, workspace.css) under the transcript of the ACTIVE conversation only:
// #typing lives in #conversation, never in a multi-chat preview column, and it is cleared the moment another chat opens.
//   - It asks every pollMs while a chat is open and the page is visible (paused while document.hidden, one ask on becoming
//     visible), and at once on a chat switch; an answer for a chat that is no longer the open one is dropped.
//   - Screen readers get ONE phrase: the visible row (#typing: text and dots) is aria-hidden, and the phrase is the TEXT of
//     #typing-live, an always-present, never-hidden, visually clipped polite status region (index.html, workspace.css). A
//     live region announces changes to its content, not to its attributes, and only while it is in the tree, so the text
//     is written only when the phrase changes (never on a repeated answer) and emptied when the row hides.
//   - Reduced motion is CSS only (workspace.css @media (prefers-reduced-motion: reduce)): the row and its phrase stay.
// Signals (attributes only): #typing data-state idle | typing, data-ref (the chat shown), data-polls (answered asks) and
// data-phrases (phrase writes into #typing-live).
(() => {
  const by = (id) => document.getElementById(id);
  const row = by('typing'), text = by('typing-text'), live = by('typing-live'), rows = by('chat-rows');
  if (!row || !text || !live || !rows) return;
  const bridge = window.msgr;
  if (!bridge) return;
  const pollMs = 1000;
  const selectedRef = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true')?.dataset.ref ?? '';
  let phrase = '', asks = 0, polls = 0, phrases = 0, timer = null;
  /** Shows `next` for `ref` (or hides the row): the visible text and the live phrase change only with the phrase. */
  const paint = (ref, next) => {
    if (next === '') {
      if (phrase !== '') { phrase = ''; row.hidden = true; text.textContent = ''; live.textContent = ''; }
    } else if (next !== phrase) {
      phrase = next; text.textContent = next; row.hidden = false; live.textContent = next; row.dataset.phrases = String(++phrases);
    }
    row.dataset.ref = phrase === '' ? '' : ref; row.dataset.state = phrase === '' ? 'idle' : 'typing';
  };
  const arm = () => { if (timer === null && !document.hidden) timer = setTimeout(() => { timer = null; void ask(); }, pollMs); };
  const ask = async () => {
    const ref = selectedRef(), mine = ++asks;
    if (ref === '') { paint('', ''); return; }
    const s = await bridge.invoke('typing.status', { ref }).catch(() => null);
    // A newer ask (a chat switch) or another open chat supersedes this answer.
    if (mine !== asks || selectedRef() !== ref) return;
    paint(ref, s && s.active === true && typeof s.phrase === 'string' ? s.phrase : '');
    row.dataset.polls = String(++polls);
    arm();
  };
  // After ui.js (and search.js, multichat.js) handled the click, the selected row names the open chat: the previous chat's
  // indicator goes at once, then this chat's is asked. A click on the chat already shown keeps its phrase (never re-announced).
  rows.addEventListener('click', () => { if (selectedRef() !== row.dataset.ref) paint('', ''); if (timer !== null) { clearTimeout(timer); timer = null; } void ask(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && timer === null) void ask(); });
  void ask();
})();
