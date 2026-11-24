'use strict';
// Settings > Sounds (MSGR-20.6-DESKTOP). A classic deferred script wrapped so it adds no global. Its ONE authority is this
// window's localStorage, and only the key 'msgr-sounds': no bridge call, network, IPC or logging. The setting belongs to this
// computer and never syncs, so there is no capability and no main-process record.
//   - #sounds (data-settings-only, hidden in the markup) shows only while body[data-view] is "settings" (ui.js writes it):
//     never on the pre-link link screen. settings-nav.js gates only the sections it lists, and Sounds has no entry, so the
//     section follows the view here.
//   - #sounds-toggle (the Message sounds checkbox next to Linked devices) is checked unless the key holds 'off': a fresh
//     profile, an absent key or a storage that throws all show sounds on (the default).
//   - A trusted change (the user's click or Space) writes the choice at once: 'off' when unchecked, the key removed when
//     checked. sounds.js reads the key before every play, so the change applies to the next sound without a reload, and a
//     window reload reads it back here. A script-made change writes nothing.
//   - After a write the checkbox shows what is STORED (re-read), so a storage that refuses the write never shows a silence
//     sounds.js would not honor; the refusal is said in the polite #sounds-status line, cleared by the next stored change.
// This script is the only writer of the key.
(() => {
  const toggle = document.getElementById('sounds-toggle');
  if (!toggle) return;
  const section = document.getElementById('sounds'), status = document.getElementById('sounds-status'), body = document.body;
  if (section && body) {
    const show = () => { section.hidden = body.dataset.view !== 'settings'; };
    new MutationObserver(show).observe(body, { attributes: true, attributeFilter: ['data-view'] });
    show();
  }
  const say = (text) => { if (status && status.textContent !== text) status.textContent = text; };
  const key = 'msgr-sounds';
  const storedOff = () => { try { return window.localStorage.getItem(key) === 'off'; } catch { return false; } };
  toggle.checked = !storedOff();
  toggle.addEventListener('change', (event) => {
    if (event.isTrusted !== true) return;
    let refused = false;
    try {
      if (toggle.checked) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, 'off');
    } catch { refused = true; }
    toggle.checked = !storedOff();
    say(refused ? `Could not save this setting on this computer. Message sounds stay ${toggle.checked ? 'on' : 'off'}.` : '');
  });
})();
