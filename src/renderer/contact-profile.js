'use strict';
// The contact profile (MSGR-18.3-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global. Its
// only authority is window.msgr.invoke over profiles.view (MSGR-15.18-DESKTOP, widened with the peer's raw profile name,
// sharedName, and username), naming the selected DIRECT chat only by its opaque row ref (#chat-rows, as safety.js follows it); the main process
// re-derives everything. Text is written with textContent only; nothing logs.
//   - Opened by a TRUSTED click / Enter / Space on the header's avatar and name block (#conversation-identity) for a direct
//     row (a group row keeps Group info: ui.js opens the details, groups.js fills them, unchanged). It sets #details
//     data-screen "profile" (contact-profile.css hides the rest of the details then); Back, Message and a chat switch set
//     "none". safety.js owns "safety" (the Verify safety number screen its row opens) and its Back returns here.
//   - Renders the Contact info artboard top to bottom: Back, the large rounded-square avatar (the profile picture's protected
//     pixels from profiles.view on a canvas, else the row's initials on the accent-soft tile), the displayed name with the
//     shared verified badge (MSGR-30.3-DESKTOP: verified-badge.js fills #contact-profile-verified; this script only shows or
//     hides that host from safety.js's state), Message (Voice and Video only while the row offers calls, as the header's call button, and
//     disabled under the same changed-safety-number gate), the Profile name and Username rows (each hidden while unknown),
//     Disappearing messages (the chat's chats.timer label as timer.js last read it, Off when none), Verify safety number
//     (Verified / Not verified + chevron) and
//     Block / Unblock <first name>. No Mute row: desktop has no mute setting.
//   - The rows run the EXISTING flows: timer.js opens #timer-menu from #contact-profile-timer, safety.js opens #safety from
//     #contact-profile-verify, block.js opens the ONE #block-confirm from #contact-profile-block (each trusted only, in its
//     owner, since a scripted click is untrusted by design). This script reads their signals: #safety data-state (Verified,
//     the check, the call gate), #block data-state (the button's verb) and #conversation-timer-button data-label (timer.js's
//     chats.timer label, re-read by timer.js after every chats.setTimer answer, so the row reads the new value on return;
//     timer.js stays the ONE renderer caller of the timer channels).
//   - Re-read on opening, on becoming visible and every refreshMs while open and visible; the pixels
//     are released while the page is hidden or the profile closes.
// Signals: #contact-profile data-loads (answered reads) and data-ref (the chat it shows).
// MSGR-18.6-DESKTOP: private nicknames over nicknames.status / nicknames.set (by the same opaque row ref).
//   - The Nickname row is the first row of the first card: "Nickname: <nickname>" or "Add nickname", with "Only you see this".
//     While one is set the title shows it (profiles.view's name, the shared resolver's) and #contact-profile-subtitle reads
//     "Nickname · profile name <the name it replaces>"; the initials come from the displayed name.
//   - A TRUSTED activation of the row opens #nickname-sheet: "Nickname for <name>", the disclosure, the NICKNAME field prefilled
//     with the nickname, a live n/32 counter that refuses input past 32 user-perceived characters (Intl.Segmenter grapheme
//     clusters, mirroring src/main/account-sync-codec.ts graphemeCount), the chat-list preview (initials + name as the list
//     renders it), Save nickname (disabled while the trimmed field is empty or unchanged), Cancel and, only while one is set,
//     Remove nickname. Save / Remove send ONE nicknames.set on a trusted click only; then the profile re-reads and the chat list
//     is asked to refresh (msgr:chats-refresh), so the row and the header follow. Escape / Cancel send nothing.
//   Signals: #contact-profile data-nickname-answers (answered sets) and #nickname-sheet hidden.
(() => {
  const by = (id) => document.getElementById(id);
  const panel = by('contact-profile'), details = by('details'), rows = by('chat-rows'), identity = by('conversation-identity');
  const bridge = window.msgr;
  if (!panel || !details || !rows || !identity || !bridge) return;
  const back = by('contact-profile-back'), avatar = by('contact-profile-avatar'), initialsNode = by('contact-profile-initials');
  const nameNode = by('contact-profile-name'), check = by('contact-profile-verified');
  const message = by('contact-profile-message'), voice = by('contact-profile-voice'), video = by('contact-profile-video');
  const nameRow = by('contact-profile-name-row'), nameValue = by('contact-profile-profile-name');
  const userRow = by('contact-profile-username-row'), userValue = by('contact-profile-username');
  const timerRow = by('contact-profile-timer'), timerValue = by('contact-profile-timer-value');
  const verifyRow = by('contact-profile-verify'), verifyValue = by('contact-profile-verify-value'), blockButton = by('contact-profile-block');
  const safety = by('safety'), block = by('block'), timerButton = by('conversation-timer-button'), call = by('conversation-call');
  const workspace = by('workspace'), field = by('composer-field');
  const nickRow = by('contact-profile-nickname'), nickText = by('contact-profile-nickname-text'), subtitle = by('contact-profile-subtitle');
  const sheet = by('nickname-sheet'), sheetTitle = by('nickname-title'), sheetCopy = by('nickname-copy'), nickField = by('nickname-field');
  const counter = by('nickname-count'), previewTile = by('nickname-preview-initials'), previewName = by('nickname-preview-name');
  const save = by('nickname-save'), cancel = by('nickname-cancel'), remove = by('nickname-remove'), nickNote = by('nickname-note');
  const refreshMs = 3000, maxNickname = 32;
  const write = (node, text) => { if (node && node.textContent !== text) node.textContent = text; };
  // MSGR-18.6-DESKTOP: the chat list's avatar (initials + tint) is chats.js's ONE rule, asked over its synchronous msgr:avatar event
  // on #chat-requests (as requests.js does); the first + last word fallback mirrors it only when chats.js is absent.
  const requestsNode = by('chat-requests');
  const avatarOf = (title) => {
    const d = { ref, title };
    if (requestsNode && typeof CustomEvent === 'function') requestsNode.dispatchEvent(new CustomEvent('msgr:avatar', { detail: d }));
    if (typeof d.initials === 'string') return { initials: d.initials, tint: typeof d.tint === 'string' ? d.tint : '' };
    const words = title.trim().split(/\s+/u).filter((w) => w !== ''), first = (w) => (w === undefined ? '' : ([...w][0] ?? '').toUpperCase());
    return { initials: words.length > 1 ? first(words[0]) + first(words[words.length - 1]) : first(words[0]), tint: '' };
  };
  const initials = (name) => avatarOf(name).initials;
  const selected = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true') ?? null;
  const screen = () => details.dataset.screen ?? 'none';
  let ref = '', row = null, displayed = '', loads = 0, timer = null, canvas = null;

  const release = () => { if (canvas) { canvas.width = 0; canvas.height = 0; canvas.remove(); canvas = null; } };
  const paint = (answer) => {
    release();
    const { width, height, rgba } = answer ?? {};
    if (!answer || answer.state !== 'ready' || document.hidden || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || width > 160
      || height < 1 || height > 160 || typeof rgba !== 'string' || rgba.length !== Math.ceil(width * height * 4 / 3) * 4) return;
    try {
      const bytes = Uint8ClampedArray.from(atob(rgba), (byte) => byte.charCodeAt(0));
      if (bytes.length !== width * height * 4) return;
      const target = document.createElement('canvas');
      target.className = 'profile-pixels'; target.setAttribute('aria-hidden', 'true'); target.width = width; target.height = height;
      const context = target.getContext('2d');
      if (!context) return;
      const image = context.createImageData(width, height);
      image.data.set(bytes); context.putImageData(image, 0, 0);
      canvas = target; avatar.append(canvas);
    } catch { /* a refused pixel buffer leaves the initials tile */ }
  };
  /** The verified row, the title check and the call gate from safety.js's last rendered state. */
  const renderSafety = () => {
    const state = safety?.dataset.state ?? 'none', verified = state === 'verified';
    if (check) check.hidden = !verified;
    write(verifyValue, verified ? 'Verified' : 'Not verified');
    if (verifyValue) verifyValue.className = verified ? 'details-value cp-accent' : 'details-value';
    verifyRow?.setAttribute('aria-label', `Verify safety number, ${verified ? 'Verified' : 'Not verified'}`);
    const gated = state === 'changed' || !call || call.disabled;
    for (const b of [voice, video]) if (b) b.disabled = gated;
  };
  /** Block / Unblock <first name> from block.js's last rendered state; disabled until it knows. */
  const renderBlock = () => {
    if (!blockButton) return;
    const state = block?.dataset.state ?? 'none', first = displayed.trim().split(/\s+/u)[0] || 'Unknown';
    write(blockButton, `${state === 'blocked' ? 'Unblock' : 'Block'} ${first}`);
    blockButton.disabled = state !== 'blocked' && state !== 'unblocked';
  };
  const renderName = (name) => {
    displayed = name; write(nameNode, name);
    // MSGR-18.6-DESKTOP: the initials of the DISPLAYED name (the row's own until chats.js repaints a renamed row).
    write(initialsNode, (row?.dataset.title === name && row.dataset.initials) || initials(name));
    identity.setAttribute('aria-label', `Contact info, ${name}`);
    renderBlock();
  };
  /** timer.js's label for the selected chat ('' until it answered: Off). */
  const renderTimer = () => {
    const label = (ref !== '' && timerButton?.dataset.label) || 'Off';
    write(timerValue, label); timerRow?.setAttribute('aria-label', `Disappearing messages, ${label}`);
  };
  const renderRows = (p) => {
    const profileName = p && p.found === true && typeof p.sharedName === 'string' ? p.sharedName : '';
    const username = p && p.found === true && typeof p.username === 'string' ? p.username : '';
    write(nameValue, profileName); if (nameRow) { nameRow.hidden = profileName === ''; nameRow.setAttribute('aria-label', `Profile name, ${profileName}`); }
    write(userValue, username); if (userRow) { userRow.hidden = username === ''; userRow.setAttribute('aria-label', `Username, ${username}`); }
  };
  // MSGR-18.6-DESKTOP: the nickname row, subtitle and sheet.
  let nick = { nickname: '', original: '' }, prefill = '', answers = 0, saving = false;
  const segmenter = typeof Intl === 'object' && typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  const clusters = (text) => (segmenter ? Array.from(segmenter.segment(text), (s) => s.segment) : Array.from(text));
  const say = (text) => { if (nickNote) { nickNote.hidden = text === ''; nickNote.textContent = text; } };
  const renderNickname = (n) => {
    nick = n && n.found === true ? { nickname: n.nickname, original: n.original } : { nickname: '', original: '' };
    const text = nick.nickname !== '' ? `Nickname: ${nick.nickname}` : 'Add nickname';
    write(nickText, text); nickRow?.setAttribute('aria-label', `${text}, Only you see this`);
    if (subtitle) { subtitle.hidden = nick.nickname === ''; write(subtitle, nick.nickname === '' ? '' : `Nickname · profile name ${nick.original}`); }
  };
  // The field as it was just before the user's edit (beforeinput / compositionstart), so an edit past 32 refuses only the NEW text.
  let before = null;
  const remember = () => { before = nickField ? { value: nickField.value, start: nickField.selectionStart, end: nickField.selectionEnd } : null; };
  /** Past 32: keeps only the inserted characters that fit at the caret (nothing already typed is cut; the caret follows them). */
  const fit = () => {
    const value = nickField.value, b = before;
    before = null;
    if (clusters(value).length <= maxNickname) return;
    if (b && Number.isInteger(b.start) && Number.isInteger(b.end) && b.start <= b.end && b.end <= b.value.length) {
      const head = b.value.slice(0, b.start), tail = b.value.slice(b.end);
      if (value.length >= head.length + tail.length && value.startsWith(head) && value.endsWith(tail)) {
        const room = Math.max(0, maxNickname - clusters(head + tail).length);
        const kept = clusters(value.slice(head.length, value.length - tail.length)).slice(0, room).join(''), next = head + kept + tail;
        if (clusters(next).length <= maxNickname) {
          nickField.value = next;
          if (typeof nickField.setSelectionRange === 'function') nickField.setSelectionRange(head.length + kept.length, head.length + kept.length);
          return;
        }
      }
    }
    nickField.value = clusters(value).slice(0, maxNickname).join(''); // no edit to compare (a scripted value): the end goes
  };
  /** The field held to 32 user-perceived characters (never mid-composition), the counter, the preview and Save's disabled rule. */
  const updateSheet = (composing = false) => {
    if (!nickField) return;
    if (composing !== true) fit();
    const parts = clusters(nickField.value);
    const count = Math.min(parts.length, maxNickname), trimmed = nickField.value.trim(), shown = trimmed || nick.original || displayed;
    write(counter, `${count}/${maxNickname}`);
    const tile = avatarOf(shown);
    write(previewName, shown); write(previewTile, tile.initials);
    if (previewTile) previewTile.className = tile.tint ? `avatar cp-preview-tile tint-${tile.tint}` : 'avatar cp-preview-tile';
    if (save) save.disabled = saving || trimmed === '' || trimmed === prefill;
  };
  const closeSheet = (focus = true) => {
    if (!sheet || sheet.hidden) return;
    sheet.hidden = true; say('');
    if (focus) nickRow?.focus();
  };
  const openSheet = () => {
    if (!sheet || !nickField || ref === '') return;
    const name = nick.original || displayed || 'Unknown', first = name.trim().split(/\s+/u)[0] || name;
    write(sheetTitle, `Nickname for ${name}`);
    write(sheetCopy, `Only you see this. It replaces their profile name and username everywhere in the app, on all your linked devices. ${first} is never told.`);
    prefill = nick.nickname; nickField.value = nick.nickname; before = null;
    if (remove) remove.hidden = nick.nickname === '';
    say(''); sheet.hidden = false; updateSheet(); nickField.focus();
  };
  const send = async (event, value) => {
    if (!event || event.isTrusted !== true || saving || ref === '') return;
    const to = ref;
    saving = true; updateSheet();
    const answer = await bridge.invoke('nicknames.set', { ref: to, nickname: value }).catch(() => null);
    saving = false;
    panel.dataset.nicknameAnswers = String(++answers);
    if (to !== ref) return;
    if (!answer || answer.done !== true) { say("Couldn't save the nickname. Try again."); updateSheet(); return; }
    closeSheet();
    rows.dispatchEvent(new CustomEvent('msgr:chats-refresh'));
    await load();
  };
  if (nickRow) nickRow.addEventListener('click', (event) => { if (event.isTrusted === true) openSheet(); });
  if (nickField) {
    nickField.addEventListener('beforeinput', (event) => { if (event.isComposing !== true) remember(); });
    nickField.addEventListener('compositionstart', remember);
    nickField.addEventListener('input', (event) => updateSheet(event.isComposing === true));
    nickField.addEventListener('compositionend', () => updateSheet());
  }
  if (save) save.addEventListener('click', (event) => { if (nickField && !save.disabled) void send(event, nickField.value.trim()); });
  if (remove) remove.addEventListener('click', (event) => { if (!remove.hidden) void send(event, ''); });
  if (cancel) cancel.addEventListener('click', () => closeSheet());
  if (sheet) sheet.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); closeSheet(); } });
  const load = async () => {
    const to = ref;
    if (to === '' || screen() === 'none') return;
    const [p, n] = await Promise.all([bridge.invoke('profiles.view', { ref: to, index: -1 }).catch(() => null),
      bridge.invoke('nicknames.status', { ref: to }).catch(() => null)]);
    if (to !== ref) return;
    renderNickname(n);
    renderName(p && p.found === true ? p.name : row?.dataset.title || 'Unknown');
    renderRows(p); renderTimer();
    // MSGR-33.8-DESKTOP: the large avatar wears the screenshot dot when profiles.view says this person allows screenshots.
    window.msgrShotsDot?.mark(avatar, p !== null && p.found === true && p.allowsShots === true, displayed, 'hidden');
    if (screen() === 'profile') paint(p); else release();
    panel.dataset.loads = String(++loads);
  };
  const schedule = () => {
    if (timer !== null) clearTimeout(timer);
    timer = ref === '' || screen() === 'none' ? null : setTimeout(() => {
      timer = null;
      if (!document.hidden && screen() !== 'none') void load().then(schedule); else schedule();
    }, refreshMs);
  };
  /** Shows the panel exactly while #details data-screen is "profile" (safety.js writes "safety" and back). */
  const sync = () => {
    panel.hidden = screen() !== 'profile';
    if (screen() !== 'profile') closeSheet(false);
    if (screen() === 'none') { release(); if (timer !== null) { clearTimeout(timer); timer = null; } }
  };
  const setScreen = (value) => { details.dataset.screen = value; sync(); };
  const open = () => {
    const r = selected();
    if (!r || r.dataset.kind !== 'direct' || !r.dataset.ref) return;
    row = r; ref = r.dataset.ref; panel.dataset.ref = ref;
    if (voice) voice.hidden = !r.dataset.call;
    if (video) video.hidden = !r.dataset.call;
    renderName(r.dataset.title || 'Unknown'); renderSafety(); renderTimer();
    setScreen('profile'); back?.focus();
    void load().then(schedule);
  };
  const activate = (event) => { if (event.isTrusted === true) open(); };
  identity.addEventListener('click', activate);
  identity.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(event); } });
  if (back) back.addEventListener('click', () => { setScreen('none'); identity.focus(); });
  if (message) message.addEventListener('click', () => {
    setScreen('none');
    if (workspace) workspace.dataset.pane = 'conversation';
    field?.focus();
  });
  // A chat switch closes the profile (and the safety screen behind it): the next chat's profile opens from its own header.
  const follow = () => {
    const r = selected(), next = r ? r.dataset.ref ?? '' : '';
    if (next === ref) return;
    ref = ''; row = null; delete panel.dataset.ref;
    if (screen() !== 'none') setScreen('none'); else sync();
  };
  rows.addEventListener('click', follow);
  rows.addEventListener('keydown', follow);
  document.addEventListener('visibilitychange', () => { if (document.hidden) release(); else if (ref !== '' && screen() !== 'none') void load(); });
  new MutationObserver(sync).observe(details, { attributes: true, attributeFilter: ['data-screen'] });
  if (safety) new MutationObserver(renderSafety).observe(safety, { attributes: true, attributeFilter: ['data-state', 'data-loads'] });
  if (block) new MutationObserver(renderBlock).observe(block, { attributes: true, attributeFilter: ['data-state', 'data-loads'] });
  if (call) new MutationObserver(renderSafety).observe(call, { attributes: true, attributeFilter: ['hidden', 'disabled'] });
  if (timerButton) new MutationObserver(renderTimer).observe(timerButton, { attributes: true, attributeFilter: ['data-label'] });
  sync();
})();
