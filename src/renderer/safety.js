'use strict';
// Safety numbers (MSGR-15.2-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global. Its only
// authority is window.msgr.invoke over safety.status / safety.verify / safety.accept, naming the selected DIRECT chat only by
// its opaque row ref (#chat-rows, as compose.js does); the main process re-derives everything. Text is written with
// textContent only.
//   - #safety in #details shows the 60-digit safety number as 12 groups of 5 (span.safety-group, the mono token font) and
//     paints the QR module matrix (the phone scans it; this computer never uses a camera) on #safety-qr, as link.js paints
//     the link code, in the same QR pair (link.css --link-qr-light / --link-qr-dark: dark on light in both modes); #safety-state says Not verified / Verified / Changed.
//   - Mark as verified (#safety-verify, shown only while unverified) and Accept new safety number (#safety-accept, in the
//     changed warning, role=alert) act ONLY on a trusted activation (event.isTrusted: never a scripted click), each sending
//     the digits it SHOWS, so the main process verifies / accepts exactly the number on screen; a refused one is said in
//     #safety-note. While a call is in flight its button is disabled.
//   - The conversation header's verified badge (#conversation-verified; MSGR-30.3-DESKTOP: the shared verified-badge.js component fills
//     it) shows only while the state is verified. It stays this script's for a direct chat; ui.js sets it at selection from the row.
//   - Re-read on a chat switch, when the page becomes visible, after each answered action, and every refreshMs while a
//     direct chat is open and the page is visible (a change arriving on a send shows without a switch).
// MSGR-18.3-DESKTOP: #safety is the Verify safety number SCREEN of the contact profile, never shown inline: it shows only while
// #details data-screen is "safety", which a TRUSTED activation of the profile's #contact-profile-verify row sets (and
// #safety-back returns to "profile", focus back on that row); contact-profile.js owns "profile" / "none" and reads #safety
// data-state for its Verified row and title check. The status is still read for every selected direct chat (the header badge,
// the profile's row), and the changed-identity warning (#safety-changed, with Accept) now lives in the conversation, outside
// #safety, so it shows on a changed state whatever the details show.
// Signals (attributes only): #safety data-state (the last rendered state) and data-loads (answered status reads).
(() => {
  const by = (id) => document.getElementById(id);
  const section = by('safety'), rows = by('chat-rows');
  if (!section || !rows) return;
  const digitsNode = by('safety-digits'), qr = by('safety-qr'), stateNode = by('safety-state'), verify = by('safety-verify');
  const changed = by('safety-changed'), accept = by('safety-accept'), note = by('safety-note'), badge = by('conversation-verified');
  const help = by('safety-help'), details = by('details'), opener = by('contact-profile-verify'), back = by('safety-back');
  const nicknameLine = by('safety-nickname'), footnote = by('safety-footnote'), changedText = by('safety-changed-text');
  const bridge = window.msgr;
  if (!bridge) return;
  const screen = () => (details ? details.dataset.screen ?? 'none' : 'none');
  const sync = () => { section.hidden = screen() !== 'safety'; };
  const refreshMs = 3000;
  const words = Object.freeze({ unverified: 'Not verified', verified: 'Verified', changed: 'Changed', unavailable: 'Not available yet' });
  const told = Object.freeze({ verify: "Couldn't mark this contact as verified. Compare the numbers again.", accept: "Couldn't accept the new safety number. Try again." });
  const say = (text) => { if (note) { note.hidden = text === ''; note.textContent = text; } };
  const selected = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true') ?? null;
  const directRef = () => { const row = selected(); return row && row.dataset.kind === 'direct' ? row.dataset.ref ?? '' : ''; };
  let ref = '', shown = '', loads = 0, busy = false, timer = null;
  const paint = (matrix) => {
    const lines = matrix === '' ? [] : matrix.split('/');
    qr.hidden = lines.length === 0;
    if (lines.length === 0) return;
    const quiet = 4, scale = 6, size = lines.length + quiet * 2;
    const css = typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement) : null;
    const color = (name) => (css ? css.getPropertyValue(name).trim() : '');
    qr.width = size * scale; qr.height = size * scale;
    const ctx = qr.getContext('2d');
    ctx.fillStyle = color('--link-qr-light'); ctx.fillRect(0, 0, qr.width, qr.height);
    ctx.fillStyle = color('--link-qr-dark');
    lines.forEach((line, y) => { for (let x = 0; x < line.length; x++) if (line[x] === '1') ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale); });
  };
  /**
   * MSGR-18.6-DESKTOP: the copy names the contact by the DISPLAYED name (nicknames.status `shown`, the shared resolver's; else the
   * selected row's title), and says "<nickname> is your nickname for <profile name>." only while a nickname is set. The
   * conversation's changed warning names the contact the same way ("Your safety number with <name> has changed. ...").
   */
  const renderCopy = (n) => {
    const row = selected(), set = Boolean(n && n.found === true && n.nickname !== '');
    const name = (n && n.found === true && n.shown) || (row && row.dataset.title) || 'your contact';
    if (help) help.textContent = `Compare this with ${name}'s screen, or scan their code, to confirm nobody is between you.`;
    if (nicknameLine) { nicknameLine.textContent = set ? `${n.nickname} is your nickname for ${n.original}.` : ''; nicknameLine.hidden = !set; }
    if (footnote) { footnote.textContent = `A check shows next to ${name} in your chats.`; footnote.hidden = verify.hidden; }
    if (changedText) changedText.textContent = `Your safety number with ${name} has changed. Messages to them wait until you accept the new one.`;
  };
  let named = null;
  const render = (s) => {
    const groups = /^\d{60}$/.test(s.digits) ? s.digits.match(/\d{5}/g) : [];
    shown = groups.length === 12 ? s.digits : '';
    digitsNode.replaceChildren(...groups.map((g) => { const span = document.createElement('span'); span.className = 'safety-group'; span.textContent = g; return span; }));
    // The group keeps its static "Safety number" label (index.html): the spans are read once, never the label AND the spans.
    paint(shown === '' ? '' : s.qr);
    // The compare / scan help only while there is a number and a code to compare or scan.
    if (help) help.hidden = shown === '' || qr.hidden;
    stateNode.textContent = words[s.state] ?? words.unavailable;
    verify.hidden = !(s.state === 'unverified' && shown !== ''); verify.disabled = busy;
    renderCopy(named);
    changed.hidden = s.state !== 'changed'; accept.disabled = busy || shown === '';
    if (badge) badge.hidden = s.state !== 'verified';
    sync(); section.dataset.state = s.state;
  };
  const clear = () => { shown = ''; named = null; if (nicknameLine) nicknameLine.hidden = true; if (footnote) footnote.hidden = true; sync(); changed.hidden = true; if (badge && ref !== '') badge.hidden = true; say(''); section.dataset.state = 'none'; };
  const load = async () => {
    const to = ref;
    if (to === '') return;
    const [s, n] = await Promise.all([bridge.invoke('safety.status', { ref: to }).catch(() => null),
      bridge.invoke('nicknames.status', { ref: to }).catch(() => null)]);
    if (to !== ref) return;
    named = n;
    if (s) render(s); else clear();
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
    const next = directRef();
    if (next === ref) return;
    ref = next; clear();
    if (ref !== '') void load().then(schedule); else schedule();
  };
  rows.addEventListener('click', () => follow());
  rows.addEventListener('keydown', () => follow());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void load(); });
  const act = (channel, failed) => async (event) => {
    if (!event || event.isTrusted !== true || busy || ref === '' || shown === '') return;
    const to = ref, digits = shown;
    busy = true; verify.disabled = true; accept.disabled = true; say('');
    const answer = await bridge.invoke(channel, { ref: to, digits }).catch(() => null);
    busy = false;
    if (to !== ref) return;
    if (!answer || answer.done !== true) say(failed);
    await load();
  };
  verify.addEventListener('click', act('safety.verify', told.verify));
  accept.addEventListener('click', act('safety.accept', told.accept));
  // MSGR-18.3-DESKTOP: the screen's two doors (trusted only); the screen itself follows #details data-screen.
  if (details && opener) {
    opener.addEventListener('click', (event) => {
      if (!event || event.isTrusted !== true || ref === '') return;
      details.dataset.screen = 'safety'; sync(); (back ?? verify).focus();
      void load();
    });
    if (back) back.addEventListener('click', () => { if (screen() !== 'safety') return; details.dataset.screen = 'profile'; sync(); opener.focus(); });
    new MutationObserver(sync).observe(details, { attributes: true, attributeFilter: ['data-screen'] });
  }
  follow();
})();
