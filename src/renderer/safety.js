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
//     #safety-note. While a call is in flight its button is disabled. MSGR-11.92-DESKTOP: an action whose re-render hides
//     its own button moves focus to #safety (tabindex=-1); a failed periodic re-read of the same chat keeps what is shown,
//     except the verified badge (hidden) and a Verified state row (shown as not available yet).
//   - The conversation header's verified badge (#conversation-verified) shows only while the state is verified.
//   - Re-read on a chat switch, when the page becomes visible, after each answered action, and every refreshMs while a
//     direct chat is open and the page is visible (a change arriving on a send shows without a switch).
// Signals (attributes only): #safety data-state (the last rendered state) and data-loads (answered status reads).
(() => {
  const by = (id) => document.getElementById(id);
  const section = by('safety'), rows = by('chat-rows');
  if (!section || !rows) return;
  const digitsNode = by('safety-digits'), qr = by('safety-qr'), stateNode = by('safety-state'), verify = by('safety-verify');
  const changed = by('safety-changed'), accept = by('safety-accept'), note = by('safety-note'), badge = by('conversation-verified');
  const help = by('safety-help');
  const bridge = window.msgr;
  if (!bridge) return;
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
    changed.hidden = s.state !== 'changed'; accept.disabled = busy || shown === '';
    if (badge) badge.hidden = s.state !== 'verified';
    section.hidden = false; section.dataset.state = s.state;
  };
  const clear = () => { shown = ''; section.hidden = true; changed.hidden = true; if (badge && ref !== '') badge.hidden = true; say(''); section.dataset.state = 'none'; };
  const load = async () => {
    const to = ref;
    if (to === '') return;
    const s = await bridge.invoke('safety.status', { ref: to }).catch(() => null);
    if (to !== ref) return;
    // MSGR-11.92-DESKTOP: a rejected / empty read of the SAME chat keeps what is shown (the changed warning included);
    // only a chat switch (follow) clears. The positive trust signal is NOT kept: the badge hides and a shown Verified
    // state row reads as unknown until an answered read renders again (a trust indicator never fails open).
    if (s) render(s);
    else { if (badge) badge.hidden = true; if (section.dataset.state === 'verified') stateNode.textContent = words.unavailable; }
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
  // MSGR-11.92-DESKTOP: `button` is the activated control and `gone` says whether the re-render hid it (Mark as verified once
  // verified, the changed warning holding Accept once accepted); focus then moves to the #safety section (tabindex=-1, which
  // now says the new state) instead of staying on a hidden button. A refused action keeps its button, and focus with it.
  const act = (channel, failed, button, gone) => async (event) => {
    if (!event || event.isTrusted !== true || busy || ref === '' || shown === '') return;
    const to = ref, digits = shown, had = document.activeElement === button;
    busy = true; verify.disabled = true; accept.disabled = true; say('');
    const answer = await bridge.invoke(channel, { ref: to, digits }).catch(() => null);
    busy = false;
    if (to !== ref) return;
    if (!answer || answer.done !== true) say(failed);
    await load();
    // Only while focus is still on the button (or already dropped to the body by its hiding): never taken from elsewhere.
    const now = document.activeElement;
    if (had && to === ref && gone() && (now === button || now === null || now === document.body)) section.focus();
  };
  verify.addEventListener('click', act('safety.verify', told.verify, verify, () => verify.hidden));
  accept.addEventListener('click', act('safety.accept', told.accept, accept, () => changed.hidden || accept.hidden));
  follow();
})();
