'use strict';
// Settings navigation (MSGR-16.12-DESKTOP). A classic deferred script wrapped so it adds no global. It has NO authority: no
// bridge call, storage, network or IPC. #settings-nav (DesktopSettings.dc.html's settings column) lists the story's sections in
// order; each button names its section by data-target / aria-controls.
//   - Shown only while body[data-view] is "settings" (ui.js writes it), together with the sections marked data-settings-only
//     (this ticket's Appearance, Privacy, Notifications, Calls, Secure backups and Help and About); the older sections keep the
//     visibility their own scripts give them.
//   - A trusted activation (click, or Enter / Space on the focused button, which the browser turns into a trusted click) marks
//     the button aria-current and moves keyboard focus to the section's heading (made focusable with tabindex=-1) and scrolls it
//     into view, so keyboard and screen-reader users land in the section. Buttons, never in-page links: the window never
//     navigates (mayNavigate() admits only the exact entrypoint).
//   - A section that is hidden right now (Username without a username, Chat folders while unlinked) is not focused: the polite
//     #settings-nav-note says it is not available, honestly, instead of moving focus to nothing.
//   - One button is always aria-current while Settings shows: the first until a trusted activation marks another.
//   - ArrowDown / ArrowUp (and Home / End) move focus between the buttons; Tab moves on as usual.
//   - MSGR-23.4-DESKTOP: another script that ALREADY took a trusted activation (stories.js's Story settings) asks for a section by
//     writing its id to #settings-nav[data-open] once Settings shows; it is taken exactly as that section's own activation and
//     the attribute removed. A name that is no entry is ignored (removed, nothing focused).
(() => {
  const nav = document.getElementById('settings-nav');
  if (!nav) return;
  const body = document.body, note = document.getElementById('settings-nav-note');
  const entries = Array.from(nav.children).filter((node) => node.dataset && node.dataset.target)
    .map((button) => ({ button, section: document.getElementById(button.dataset.target) })).filter((entry) => entry.section !== null);
  const own = entries.map((entry) => entry.section).filter((section) => section.hasAttribute('data-settings-only'));
  const say = (text) => { if (note && note.textContent !== text) note.textContent = text; };
  const mark = (entry) => { for (const other of entries) other.button.setAttribute('aria-current', other === entry ? 'true' : 'false'); };
  const show = () => {
    const on = body.dataset.view === 'settings';
    nav.hidden = !on;
    for (const section of own) section.hidden = !on;
    if (!on) say('');
    // As the design's column, one entry is always current while Settings shows: the first (Appearance, the top of the page)
    // until an entry is activated.
    if (on && entries.length > 0 && !entries.some((entry) => entry.button.getAttribute('aria-current') === 'true')) mark(entries[0]);
  };
  const shown = (node) => { for (let at = node; at && at !== body; at = at.parentNode) if (at.hidden) return false; return true; };
  const go = (entry) => {
    mark(entry);
    if (!shown(entry.section)) { say(`${entry.button.textContent} is not available on this computer right now.`); return; }
    const heading = document.getElementById(entry.section.getAttribute('aria-labelledby') || '') || entry.section;
    if (heading.getAttribute('tabindex') === null) heading.setAttribute('tabindex', '-1');
    say('');
    heading.focus();
    if (typeof heading.scrollIntoView === 'function') heading.scrollIntoView({ block: 'start' });
  };
  entries.forEach((entry, index) => {
    entry.button.addEventListener('click', (event) => { if (event.isTrusted) go(entry); });
    entry.button.addEventListener('keydown', (event) => {
      const last = entries.length - 1;
      const to = { ArrowDown: Math.min(index + 1, last), ArrowUp: Math.max(index - 1, 0), Home: 0, End: last }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      entries[to].button.focus();
    });
  });
  new MutationObserver(show).observe(body, { attributes: true, attributeFilter: ['data-view'] });
  const open = () => {
    const target = nav.dataset.open;
    if (target === undefined) return;
    delete nav.dataset.open;
    const entry = entries.find((e) => e.button.dataset.target === target);
    if (entry && body.dataset.view === 'settings') { show(); go(entry); }
  };
  new MutationObserver(open).observe(nav, { attributes: true, attributeFilter: ['data-open'] });
  show();
})();
