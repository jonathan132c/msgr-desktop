'use strict';
// Block / Unblock (MSGR-15.7-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global. Its only
// authority is window.msgr.invoke over chats.blockStatus / chats.block / chats.unblock, naming a person ONLY by the opaque row
// ref the chat list or the requests list shows; the main process re-derives everything and asks the server first. Text is
// written with textContent only. Three entry points, ONE confirm:
//   - #block in #details for the selected DIRECT chat (#chat-rows, as safety.js follows it): the state row ("You blocked this
//     person" while blocked, the iOS blockedText) and #block-open, labelled Block / Unblock from chats.blockStatus; re-read on a
//     switch, when the page becomes visible, after each answer and every refreshMs while a direct chat is open and visible.
//   - the chat row menu's #row-menu-block (folders.js labels and shows it for a direct row and writes the opened row's ref on
//     #row-menu data-ref; it acts on THAT ref, never a row index).
//   - a direct request's button.request-block in #request-rows (requests.js renders it beside Accept / Report; requests.js
//     reloads its list when #block-confirm data-acted moves).
//   - MSGR-18.3-DESKTOP: the contact profile's #contact-profile-block for the same selected direct chat, labelled here from the
//     same chats.blockStatus answer ("Block <first name>" / "Unblock <first name>", hidden while unknown).
// Each only OPENS the modal #block-confirm (naming the person; focus on Cancel; Tab stays inside; its copy discloses what
// happens), and only on a trusted click. Cancel or Escape closes it, sends NOTHING and returns focus to the opener; only a
// TRUSTED click on #block-ok sends ONE chats.block / chats.unblock for the ref it was opened on. Nothing here unblocks on its
// own: no receive, Accept or send path reaches chats.unblock. Each answer is said once in #block-live (a polite status region).
// MSGR-11.135-DESKTOP: focus goes back to the opener BEFORE the round trip (never left in the hidden dialog, which the platform
// drops to <body>), and a failed answer (offline | limit | unavailable | failed) is also SHOWN in #block-note (not a live
// region, so it is never said twice), cleared by the next confirm, a done / unchanged answer or a chat switch.
// Signals: #block data-state (blocked | unblocked | none) / data-loads; #block-confirm data-state (open | closed),
// data-answer (cancelled | done | unchanged | offline | limit | unavailable | failed) and data-acted (answered sends).
// Named gap: the design of record has no block artboard: the section reuses the details card rows (workspace.css .details-row),
// the dialog the folder delete confirm (workspace.css .folder-confirm).
(() => {
  const by = (id) => document.getElementById(id);
  const box = by('block-confirm'), verbNode = by('block-verb'), nameNode = by('block-name'), copyBlock = by('block-copy-block'), copyUnblock = by('block-copy-unblock');
  const cancel = by('block-cancel'), ok = by('block-ok'), live = by('block-live');
  const bridge = window.msgr;
  if (!bridge || !box || !verbNode || !nameNode || !copyBlock || !copyUnblock || !cancel || !ok || !live) return;
  const section = by('block'), stateNode = by('block-state'), opener = by('block-open'), rows = by('chat-rows');
  const rowMenu = by('row-menu'), menuItem = by('row-menu-block'), requestRows = by('request-rows');
  const refreshMs = 3000;
  const told = Object.freeze({ blocked: 'Blocked. They can no longer reach you here.', unblocked: 'Unblocked. New messages from them can arrive again.',
    unchanged: 'Nothing changed.', offline: 'Could not complete that. Try again.', limit: "You've blocked as many people as you can. Unblock someone first.",
    unavailable: 'That chat is no longer available.', failed: 'Could not complete that. Try again.' });
  const say = (text) => { live.textContent = ''; live.textContent = text; };
  const note = by('block-note');
  const show = (text) => { if (!note) return; note.textContent = text; note.hidden = text === ''; };
  const asking = { ref: null, blocked: false, opener: null };
  let acted = 0;

  // The ONE confirm.
  function ask(ref, title, blocked, from) {
    if (asking.ref !== null || typeof ref !== 'string' || !/^[0-9a-f]{32}$/.test(ref)) return;
    asking.ref = ref; asking.blocked = blocked; asking.opener = from;
    verbNode.textContent = blocked ? 'Unblock' : 'Block'; nameNode.textContent = title || 'Unknown'; ok.textContent = blocked ? 'Unblock' : 'Block';
    copyBlock.hidden = blocked; copyUnblock.hidden = !blocked;
    show('');
    box.hidden = false; box.dataset.state = 'open';
    cancel.focus();
  }
  function close(restore) {
    const from = asking.opener;
    asking.ref = null; asking.opener = null; box.hidden = true; box.dataset.state = 'closed';
    if (restore) from?.focus();
  }
  const cancelAsk = () => { if (asking.ref === null) return; close(true); box.dataset.answer = 'cancelled'; };
  cancel.addEventListener('click', cancelAsk);
  // As the folder confirm: only Escape and Tab are handled; Enter / Space activate the focused button natively (a trusted click).
  box.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); cancelAsk(); return; }
    if (event.key === 'Tab') { event.preventDefault(); (event.target === cancel ? ok : cancel).focus(); }
  });
  ok.addEventListener('click', async (event) => {
    if (event.isTrusted !== true || asking.ref === null) return; // a script-made click blocks / unblocks nothing
    const { ref, blocked, opener: from } = asking;
    close(true); // focus on the opener while the round trip runs, not in the dialog it hides
    const r = await bridge.invoke(blocked ? 'chats.unblock' : 'chats.block', { ref }).catch(() => null);
    const state = r === null ? 'failed' : r.done === true ? (r.state === 'unchanged' ? 'unchanged' : 'done') : (Object.hasOwn(told, r.state) ? r.state : 'failed');
    say(state === 'done' ? (blocked ? told.unblocked : told.blocked) : told[state]);
    show(state === 'done' || state === 'unchanged' ? '' : told[state]);
    box.dataset.answer = state; box.dataset.acted = String(++acted);
    if (from && document.body.contains(from)) from.focus(); // a request row that left its list: requests.js refocuses after its reload
    void load();
  });

  // The details section of the selected direct chat.
  const selected = () => (rows ? Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true') ?? null : null);
  const directRow = () => { const row = selected(); return row && row.dataset.kind === 'direct' ? row : null; };
  let ref = '', loads = 0, timer = null, shown = null;
  const profileBlock = by('contact-profile-block');
  const firstName = (title) => (title || 'Unknown').trim().split(/\s+/)[0] || 'Unknown';
  const clear = () => { shown = null; if (profileBlock) profileBlock.hidden = true; if (section) { section.hidden = true; section.dataset.state = 'none'; } };
  const load = async () => {
    if (!section || !stateNode || !opener) return;
    const to = ref;
    if (to === '') return;
    const s = await bridge.invoke('chats.blockStatus', { ref: to }).catch(() => null);
    if (to !== ref) return;
    if (!s || s.known !== true) clear();
    else {
      shown = s.blocked === true;
      stateNode.textContent = shown ? 'You blocked this person' : 'Not blocked';
      opener.textContent = shown ? 'Unblock' : 'Block';
      if (profileBlock) { profileBlock.textContent = `${shown ? 'Unblock' : 'Block'} ${firstName(directRow()?.dataset.title)}`; profileBlock.hidden = false; }
      section.hidden = false; section.dataset.state = shown ? 'blocked' : 'unblocked';
    }
    section.dataset.loads = String(++loads);
  };
  const schedule = () => {
    if (timer !== null) clearTimeout(timer);
    timer = ref === '' ? null : setTimeout(() => {
      timer = null;
      const before = ref; follow();
      if (before === ref) { if (!document.hidden) void load().then(schedule); else schedule(); }
    }, refreshMs);
  };
  const follow = () => {
    const row = directRow(), next = row ? row.dataset.ref ?? '' : '';
    if (next === ref) return;
    ref = next; clear(); show('');
    if (ref !== '') void load().then(schedule); else schedule();
  };
  if (section && stateNode && opener && rows) {
    rows.addEventListener('click', () => follow());
    rows.addEventListener('keydown', () => follow());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void load(); });
    opener.addEventListener('click', (event) => {
      if (event.isTrusted !== true || ref === '' || shown === null) return;
      ask(ref, directRow()?.dataset.title ?? '', shown, opener);
    });
    if (profileBlock) {
      profileBlock.addEventListener('click', (event) => {
        if (event.isTrusted !== true || ref === '' || shown === null) return;
        ask(ref, directRow()?.dataset.title ?? '', shown, profileBlock);
      });
    }
    follow();
  }

  // The chat row menu's Block / Unblock (folders.js shows it for a direct row, labelled from one chats.blockStatus ask).
  if (rowMenu && menuItem) {
    menuItem.addEventListener('click', (event) => {
      const at = rowMenu.dataset.ref ?? '';
      if (event.isTrusted !== true || menuItem.hidden || at === '') return;
      const row = rows ? Array.from(rows.children).find((r) => r.dataset.ref === at) ?? null : null;
      ask(at, row?.dataset.title ?? '', menuItem.dataset.blocked === 'true', row);
    });
  }
  // A direct request's Block (requests.js renders it; a request is never blocked, so it always blocks).
  if (requestRows) {
    requestRows.addEventListener('click', (event) => {
      let b = event.target;
      while (b && b !== requestRows && !(b.tagName === 'BUTTON' && String(b.className).split(' ').includes('request-block'))) b = b.parentNode;
      if (!b || b === requestRows || event.isTrusted !== true) return;
      const item = b.parentNode;
      ask(item?.dataset.ref, item?.dataset.title ?? '', false, b);
    });
  }
})();
