// TEST BUILD ONLY (MSGR-18.3-DESKTOP): index.html's #contact-profile section for fixtures/chats/chats-ui.mjs `contactProfile: true`,
// built with that fixture's own element() / tree() fakes, in the shipped markup's order (Back, avatar with its initials span,
// the title with the verified check, the action buttons, the Profile name / Username card, the Disappearing messages / Verify
// safety number card, Block), with the hidden / disabled / aria state the markup gives it. contact-profile-ui.test.mjs pins this
// order against the shipped index.html, so the fake cannot drift from it silently.
export const profileOrder = Object.freeze(['contact-profile-back', 'contact-profile-avatar', 'contact-profile-name', 'contact-profile-message',
  'contact-profile-voice', 'contact-profile-video', 'contact-profile-name-row', 'contact-profile-username-row', 'contact-profile-timer',
  'contact-profile-verify', 'contact-profile-block']);

export function contactProfileSection({ element, tree }) {
  const button = (id, text, attrs = {}) => { const b = element('button', id); b.type = 'button'; if (text) b.textContent = text; for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v); return b; };
  const span = (id, cls = '') => { const s = element('span', id); s.className = cls; return s; };
  const row = (id, label, valueId, cls) => { const r = tree(element('div', id), span(null), span(valueId, cls)); r.className = 'details-row cp-row'; r.setAttribute('role', 'group'); r.setAttribute('aria-label', label);
    r.children[0].textContent = label; r._hidden = true; return r; };
  const value = (id, text) => { const s = span(id, 'details-value'); s.textContent = text; return s; };
  const timer = tree(button('contact-profile-timer', '', { 'aria-haspopup': 'menu', 'aria-controls': 'timer-menu', 'aria-label': 'Disappearing messages, Off' }), span(null), value('contact-profile-timer-value', 'Off'));
  timer.children[0].textContent = 'Disappearing messages';
  const verify = tree(button('contact-profile-verify', '', { 'aria-label': 'Verify safety number, Not verified' }), span(null), value('contact-profile-verify-value', 'Not verified'));
  verify.children[0].textContent = 'Verify safety number';
  for (const b of [timer, verify]) b.className = 'details-row cp-row';
  const check = span('contact-profile-verified', 'verified'); check.setAttribute('role', 'img'); check.setAttribute('aria-label', 'Verified'); check._hidden = true;
  const voice = button('contact-profile-voice', 'Voice', { 'aria-label': 'Voice call' }), video = button('contact-profile-video', 'Video', { 'aria-label': 'Video call' });
  for (const b of [voice, video]) { b.disabled = true; b._hidden = true; }
  const block = button('contact-profile-block', 'Block', { 'aria-haspopup': 'dialog' }); block.disabled = true;
  const avatar = tree(span('contact-profile-avatar', 'cp-avatar'), span('contact-profile-initials')); avatar.setAttribute('aria-hidden', 'true');
  const section = tree(element('section', 'contact-profile'), button('contact-profile-back', '', { 'aria-label': 'Back to the conversation' }), avatar,
    tree(element('h2'), span('contact-profile-name'), check),
    tree(element('div'), button('contact-profile-message', 'Message', { 'aria-label': 'Message' }), voice, video),
    tree(element('div'), row('contact-profile-name-row', 'Profile name', 'contact-profile-profile-name', 'details-value'), row('contact-profile-username-row', 'Username', 'contact-profile-username', 'details-value cp-mono')),
    tree(element('div'), timer, verify), block);
  section._hidden = true;
  return section;
}
