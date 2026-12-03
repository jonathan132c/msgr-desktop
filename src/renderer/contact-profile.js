'use strict';
// The contact profile (MSGR-18.3-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global. Its
// only authority is window.msgr.invoke over chats.profile (the Username row) and profiles.view (the Profile name row: the
// decrypted profile name, read only, never pixels), naming the selected DIRECT chat only by its opaque row ref (#chat-rows, as
// safety.js does); the main process re-derives everything. Text is written with textContent only; every action needs a trusted
// activation (event.isTrusted: never a scripted click).
//   - The conversation header's avatar + name block (#conversation-profile) opens, for a direct chat, the profile in #details
//     (opening the details column if it was closed; focus moves to its Back); for a group (or Note to Self) it opens the Details view exactly as the
//     details toggle shows it (ui.js titles a group's Group details). Its accessible name says which.
//   - #details data-screen is details | profile | safety: this script owns which of #contact-profile and the existing safety-
//     number screen (#safety, safety.js) shows; a chat switch returns to details.
//   - The profile paints the header's displayed name (Unknown without one), the initials tile (profile.js paints the shared
//     picture over it), Profile name / Username rows (hidden when ''), and Voice / Video only while the header offers a call
//     (#conversation-call shown), disabled while the changed-identity warning (#safety-changed) shows; they act as that header
//     button does. The existing flows paint their own rows: timer.js the Disappearing messages value (and opens its menu from
//     the row), safety.js the Verify safety number value and the title's verified check, block.js Block / Unblock <first name>
//     (and opens its confirm from the button).
//   - Message returns to the conversation (the composer gets focus); Verify safety number opens #safety (#safety-back returns).
// Signals (attributes only): #details data-screen; #contact-profile data-loads (answered profile reads).
(() => {
  const by = (id) => document.getElementById(id);
  const rows = by('chat-rows'), details = by('details'), panel = by('contact-profile'), header = by('conversation-profile');
  const workspace = by('workspace'), toggle = by('details-toggle'), bridge = window.msgr;
  if (!rows || !details || !panel || !header || !workspace || !toggle || !bridge) return;
  const safety = by('safety'), safetyBack = by('safety-back'), changed = by('safety-changed'), call = by('conversation-call');
  const composer = by('composer-field'), shownName = by('conversation-name');
  const node = { back: by('contact-profile-back'), avatar: by('contact-profile-avatar'), title: by('contact-profile-title'),
    message: by('contact-profile-message'), voice: by('contact-profile-voice'), video: by('contact-profile-video'),
    nameRow: by('contact-profile-name-row'), name: by('contact-profile-profile-name'), userRow: by('contact-profile-username-row'),
    user: by('contact-profile-username'), verify: by('contact-profile-verify') };
  if (Object.values(node).some((n) => !n)) return;
  const write = (n, value) => { if (n.textContent !== value) n.textContent = value; };
  const pictured = () => Array.from(node.avatar.children).some((child) => child.className === 'profile-pixels');
  const trusted = (event) => Boolean(event) && event.isTrusted === true;
  const selected = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true') ?? null;
  let ref = '', current = '', loads = 0, profileName = '', username = '';

  const setScreen = (screen) => {
    details.dataset.screen = screen;
    panel.hidden = screen !== 'profile';
    if (safety) safety.hidden = screen !== 'safety';
    if (safetyBack) safetyBack.hidden = screen !== 'safety';
  };
  const row = () => { const r = selected(); return r && r.dataset.ref === ref ? r : null; };
  const paint = () => {
    const r = row(), title = (shownName && shownName.textContent) || r?.dataset.title || 'Unknown';
    // The initials only while profile.js has no picture painted in the avatar (a text write would remove its canvas).
    write(node.title, title); if (!pictured()) write(node.avatar, r?.dataset.initials ?? ''); node.avatar.setAttribute('aria-label', title);
    node.nameRow.hidden = profileName === ''; write(node.name, profileName); node.nameRow.setAttribute('aria-label', `Profile name, ${profileName}`);
    node.userRow.hidden = username === ''; write(node.user, username); node.userRow.setAttribute('aria-label', `Username, ${username}`);
    // Voice / Video exactly where the header offers a call, under the same changed-safety-number gate.
    const calls = Boolean(call) && !call.hidden, gated = Boolean(changed) && !changed.hidden;
    node.voice.hidden = !calls; node.video.hidden = !calls; node.voice.disabled = gated; node.video.disabled = gated;
  };
  const load = async () => {
    const to = ref;
    if (to === '') return;
    const [p, v] = await Promise.all([bridge.invoke('chats.profile', { ref: to }).catch(() => null),
      bridge.invoke('profiles.view', { ref: to, index: -1 }).catch(() => null)]);
    if (to !== ref) return;
    username = p && typeof p.username === 'string' ? p.username : '';
    profileName = v && v.found === true && typeof v.name === 'string' ? v.name : '';
    paint();
    panel.dataset.loads = String(++loads);
  };
  const follow = () => {
    const r = selected(), key = r?.dataset.ref ?? '';
    if (r) {
      const kind = r.dataset.kind, what = kind === 'direct' ? 'Contact info' : kind === 'group' ? 'Group info' : 'Details';
      header.setAttribute('aria-label', `${what}, ${r.dataset.title || 'Unknown'}`);
    }
    if (key === current) return;
    current = key; ref = ''; profileName = ''; username = '';
    setScreen('details');
  };
  const open = () => {
    const r = selected();
    if (!r) return;
    if (workspace.dataset.details !== 'open') toggle.click();
    if (r.dataset.kind !== 'direct') { ref = ''; setScreen('details'); return; }
    const next = r.dataset.ref ?? '';
    if (next !== ref) { profileName = ''; username = ''; }
    ref = next; setScreen('profile'); paint(); node.back.focus();
    void load();
  };
  rows.addEventListener('click', () => follow());
  rows.addEventListener('keydown', () => follow());
  header.addEventListener('click', (event) => { if (trusted(event)) { follow(); open(); } });
  node.back.addEventListener('click', (event) => { if (trusted(event)) { setScreen('details'); header.focus(); } });
  node.message.addEventListener('click', (event) => { if (trusted(event)) { setScreen('details'); if (composer) composer.focus(); } });
  for (const button of [node.voice, node.video]) {
    button.addEventListener('click', (event) => { if (trusted(event) && call && !call.hidden && !button.disabled) call.click(); });
  }
  node.verify.addEventListener('click', (event) => { if (trusted(event) && ref !== '') { setScreen('safety'); if (safetyBack) safetyBack.focus(); } });
  if (safetyBack) {
    safetyBack.addEventListener('click', (event) => { if (trusted(event) && ref !== '') { setScreen('profile'); node.verify.focus(); void load(); } });
  }
  setScreen('details');
  follow();
})();
