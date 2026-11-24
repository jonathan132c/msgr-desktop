'use strict';
// Settings > Username (MSGR-16.4-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global. Its
// only authority is window.msgr.invoke over username.status / username.check / username.change / username.copyLink /
// username.resetLink; it has no clipboard, network or storage of its own (Copy is written by the main process).
//   - #username shows only while the account has a username (status `set`), as the board's Username.dc.html: the field holds
//     the nickname and #username-suffix the read-only .NN; the QR card paints the CURRENT opaque link's module matrix on
//     #username-qr (link.css's QR pair --link-qr-light / --link-qr-dark) above the link text (the same link Copy writes).
//   - Typing (as msgr-ios UsernameModel): the pending reservation is dropped at once (Change disabled, the suffix cleared), then
//     ONE debounced username.check; an answer for an older text is dropped. `available` shows the reserved .NN and enables
//     Change username; every refusal says the phone's copy verbatim in #username-note.
//   - Change username, Copy and Reset link and QR code act ONLY on a trusted activation (event.isTrusted: a script-made click
//     sends nothing). Each answer is said once in #username-live (one always-present polite status region).
// Read once at load; re-read every pollMs only while Settings is the view (body[data-view="settings"]) and the page is visible,
// on entering Settings or becoming visible there, and after each action; a rejected read keeps what is shown (MSGR-11.113-DESKTOP).
// Text is written with textContent only. While the status has no link yet, #username-link-note (the markup's copy) shows.
// Signals: #username data-state (unavailable | none | set), data-link (pending | ready | none) and data-sends (requests sent
// by an action), #username-input data-check (the last check's state).
(() => {
  const by = (id) => document.getElementById(id);
  const section = by('username'), input = by('username-input'), suffixNode = by('username-suffix'), note = by('username-note'), change = by('username-change');
  const qr = by('username-qr'), linkNode = by('username-link'), linkNote = by('username-link-note'), copyButton = by('username-copy'), reset = by('username-reset'), live = by('username-live');
  if (!section || !input || !suffixNode || !note || !change || !qr || !linkNode || !linkNote || !copyButton || !reset || !live) return;
  const bridge = window.msgr;
  if (!bridge) return;
  const pollMs = 3000, debounceMs = 400;
  // msgr-ios UsernameModel.Failure.message, verbatim (the phone of record).
  const failures = Object.freeze({ invalid: 'Use 3 to 32 letters, numbers or _, not starting with a number.', 'not-allowed': "That name can't be used",
    'no-free-number': 'No free number for that name, try another', expired: 'That reservation expired. Try again.', offline: 'Could not reach the server. Try again.' });
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const say = (text) => { live.textContent = text; };
  const tell = (state) => { const text = failures[state] ?? ''; note.hidden = text === ''; write(note, text); if (text !== '') { note.dataset.tone = 'warn'; say(text); } };
  let current = { nickname: '', suffix: '' }, editing = false, pending = '', checks = 0, debounce = null, timer = null, busy = false, sends = 0, painted = '';

  const paint = (matrix) => {
    if (matrix === painted) return;
    painted = matrix;
    const lines = matrix === '' ? [] : matrix.split('/');
    qr.hidden = lines.length === 0;
    if (lines.length === 0) return;
    const quiet = 4, scale = 4, size = lines.length + quiet * 2;
    const css = typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement) : null;
    const color = (name) => (css ? css.getPropertyValue(name).trim() : '');
    qr.width = size * scale; qr.height = size * scale;
    const ctx = qr.getContext('2d');
    ctx.fillStyle = color('--link-qr-light'); ctx.fillRect(0, 0, qr.width, qr.height);
    ctx.fillStyle = color('--link-qr-dark');
    lines.forEach((line, y) => { for (let x = 0; x < line.length; x++) if (line[x] === '1') ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale); });
  };
  const render = (s) => {
    const state = s && typeof s.state === 'string' ? s.state : 'unavailable';
    section.dataset.state = state;
    section.hidden = state !== 'set';
    if (state !== 'set') { paint(''); write(linkNode, ''); linkNote.hidden = true; section.dataset.link = 'none'; copyButton.disabled = true; reset.disabled = true; return; }
    current = { nickname: s.nickname, suffix: s.suffix };
    if (!editing) { if (input.value !== s.nickname) input.value = s.nickname; write(suffixNode, s.suffix); }
    write(linkNode, s.link); paint(s.qr);
    // No link yet (minted in the background, or its mint keeps failing and is retried): the note says so, and a link that
    // arrives after it was shown is said once.
    const link = s.link === '' ? 'pending' : 'ready';
    if (link === 'ready' && section.dataset.link === 'pending') say('Your link and QR code are ready');
    section.dataset.link = link; linkNote.hidden = link === 'ready';
    copyButton.disabled = s.link === '';
    reset.disabled = busy;
  };
  // The poll runs only while Settings is the view (ui.js body[data-view]) and the page is visible; entering Settings re-reads.
  const body = document.body;
  const shown = () => !document.hidden && body.dataset.view === 'settings';
  const arm = () => { if (timer === null && shown()) timer = setTimeout(() => { timer = null; void load(); }, pollMs); };
  // A rejected poll (a transient IPC failure) keeps what is shown, mid-edit too; only an answer renders (an explicit
  // `unavailable` or `none` still hides the section).
  const load = async () => {
    const s = await bridge.invoke('username.status', {}).catch(() => undefined);
    if (s !== undefined) render(s);
    arm();
  };
  if (typeof MutationObserver === 'function') new MutationObserver(() => { if (timer === null && shown()) void load(); }).observe(body, { attributes: true, attributeFilter: ['data-view'] });

  const check = async () => {
    const text = input.value, mine = ++checks;
    const r = await bridge.invoke('username.check', { nickname: text }).catch(() => null);
    if (mine !== checks || input.value !== text) return;
    const state = r && typeof r.state === 'string' ? r.state : 'offline';
    input.dataset.check = state;
    if (state === 'available') {
      pending = r.username; write(suffixNode, r.username.slice(r.username.lastIndexOf('.'))); tell(''); change.disabled = false;
      say(`${r.username} is available`);
    } else if (state === 'current') { editing = false; write(suffixNode, current.suffix); tell(''); }
    else tell(state);
  };
  input.addEventListener('input', () => {
    // Editing drops the pending reservation at once (nothing is sent for that), then one debounced check.
    pending = ''; change.disabled = true; checks++;
    if (debounce !== null) { clearTimeout(debounce); debounce = null; }
    editing = input.value !== current.nickname;
    write(suffixNode, editing ? '' : current.suffix); tell('');
    if (editing) debounce = setTimeout(() => { debounce = null; void check(); }, debounceMs);
  });
  const act = (handler) => async (event) => {
    if (!event || event.isTrusted !== true || busy) return;
    busy = true; section.dataset.sends = String(++sends);
    try { await handler(); } finally { busy = false; void load(); }
  };
  change.addEventListener('click', act(async () => {
    if (pending === '') return;
    const asked = pending; change.disabled = true;
    const r = await bridge.invoke('username.change', { username: asked }).catch(() => null);
    const state = r && typeof r.state === 'string' ? r.state : 'offline';
    if (state === 'changed') {
      editing = false; pending = ''; tell('');
      const dot = r.username.lastIndexOf('.');
      current = { nickname: r.username.slice(0, dot), suffix: r.username.slice(dot) };
      input.value = current.nickname; write(suffixNode, current.suffix);
      say(`Your username is now ${r.username}`);
    } else {
      if (state !== 'offline') { pending = ''; write(suffixNode, ''); }
      else change.disabled = false;
      tell(state);
    }
  }));
  copyButton.addEventListener('click', act(async () => {
    const r = await bridge.invoke('username.copyLink', {}).catch(() => null);
    say(r && r.copied === true ? 'Link copied' : 'Could not copy the link. Try again.');
  }));
  reset.addEventListener('click', act(async () => {
    const r = await bridge.invoke('username.resetLink', {}).catch(() => null);
    const state = r && typeof r.state === 'string' ? r.state : 'offline';
    say(state === 'reset' ? 'Your link and QR code were reset. The old link no longer works.' : failures.offline);
  }));
  document.addEventListener('visibilitychange', () => { if (timer === null && shown()) void load(); });
  void load();
})();
