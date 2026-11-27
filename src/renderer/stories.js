'use strict';
// Stories list (MSGR-23.4-DESKTOP). A classic deferred script wrapped so it adds no global; text is written with textContent
// only and every action fires only on a trusted event (event.isTrusted). Its only authority is the frozen window.msgr.invoke
// bridge over stories.status, stories.list and stories.setEnabled (no aci, group id, content or key ever crosses: a row is a
// name, a meta line, its section and an opaque ref; every word of the meta line is the main process's).
//   - The rail entry: nav#rail[data-stories] is "enabled" only while stories.status answers the local Stories switch on (the
//     markup starts "disabled"; workspace.css hides the entry then, it is never removed); ui.js owns the view it opens.
//   - The column (#stories, design/msgr/DesktopStories.dc.html): New and Viewed rows, re-read only when the status revision moves
//     (the main process moves it once per effective change: a story stored, an expiry sweep, the switch), when the row count
//     differs, on entering Stories and once a minute (the "N h ago" ages move with the clock); otherwise a poll fetches no rows.
//     Each row is a keyboard-focusable button named "View <Name>’s story, <meta>", its ring and initials aria-hidden.
//     Opening Stories selects the first New row (aria-current="true", the only current row); a trusted click selects a row
//     (the viewer that opens it is MSGR-23.13-DESKTOP stories-viewer.js, which reads #stories[data-selected] and moves the
//     selection by writing #stories[data-select]; past the last row it selects nothing and the list then stays unselected
//     until Stories is entered again or a row is chosen). #stories[data-renders] counts the row rebuilds (one per revision move).
//     A refresh returns keyboard focus to the same opaque row ref if it survives, including a move between sections.
//     One always-present polite region announces section counts while Stories shows; unchanged counts never rewrite it.
//   - Story settings (the 44 px button): a trusted activation opens Settings (the rail's own Settings entry) and asks
//     settings-nav.js for Privacy (#settings-nav[data-open]).
//   - Settings > Privacy's Stories switch (#privacy-stories, role=switch): disabled until a status answer, aria-checked from it;
//     a trusted click sends ONE stories.setEnabled (none while one is in flight), then re-reads the status.
// Polled every second while the page is visible; a failed status closes the entry; without the bridge Stories stays disabled.
(() => {
  const by = (id) => document.getElementById(id);
  const rail = by('rail'), view = by('stories'), fresh = by('stories-new'), seen = by('stories-viewed');
  const settingsButton = by('stories-settings'), toggle = by('privacy-stories'), live = by('stories-live'), bridge = window.msgr;
  if (!rail || !view || !fresh || !seen) return;
  const setRail = (on) => { const v = on ? 'enabled' : 'disabled'; if (rail.dataset.stories !== v) rail.dataset.stories = v; };
  if (!bridge) { setRail(false); return; }
  const tints = ['', 'orange', 'green', 'blue', 'purple'];
  const el = (tag, cls) => { const n = document.createElement(tag); n.className = cls; return n; };
  const initials = (title) => {
    const words = title.split(/\s+/).filter((w) => w !== ''), first = (w) => (w === undefined ? '' : Array.from(w)[0].toUpperCase());
    return words.length > 1 ? first(words[0]) + first(words[words.length - 1]) : first(words[0]);
  };
  const tint = (ref) => tints[parseInt(ref.slice(-2), 16) % tints.length] || '';
  const count = (n) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(500, Math.round(n))) : 0);

  let selected = null, revision = null, shown = [], enabled = false, available = false, renders = 0, polls = 0, busy = false;
  const announce = (text) => { if (live && live.textContent !== text) live.textContent = text; };
  const announceRows = () => {
    if (document.body.dataset.view !== 'stories') return;
    const n = shown.filter((r) => r.section === 'new').length;
    announce(`New: ${n}. Viewed: ${shown.length - n}.`);
  };
  const nodes = () => [...fresh.children, ...seen.children];
  // MSGR-23.13-DESKTOP: #stories[data-selected] mirrors the selection for the viewer (stories-viewer.js); `cleared` keeps the
  // list with nothing selected after the viewer passed the last row, until Stories is entered again or a row is chosen.
  let cleared = false;
  const paintSelection = () => {
    for (const n of nodes()) n.setAttribute('aria-current', n.dataset.ref === selected ? 'true' : 'false');
    if (view.dataset.selected !== (selected ?? '')) view.dataset.selected = selected ?? '';
  };
  const selectFirstNew = () => { cleared = false; selected = shown.find((r) => r.section === 'new')?.ref ?? null; paintSelection(); };
  const row = (r) => {
    const name = typeof r.name === 'string' && r.name !== '' ? r.name : 'Unknown', meta = typeof r.meta === 'string' ? r.meta : '';
    const b = el('button', 'story-row'), t = tint(r.ref);
    b.type = 'button'; b.dataset.ref = r.ref; b.dataset.section = r.section;
    b.setAttribute('aria-label', `View ${name}’s story, ${meta}`);
    const avatar = el('span', 'story-avatar'), ring = el('span', `story-ring story-ring-${r.section === 'new' ? 'new' : 'viewed'}`);
    const ini = el('span', t ? `story-initials tint-${t}` : 'story-initials');
    avatar.setAttribute('aria-hidden', 'true'); ring.setAttribute('aria-hidden', 'true'); ini.textContent = initials(name);
    avatar.appendChild(ring); avatar.appendChild(ini);
    const text = el('span', 'story-text'), n = el('span', 'story-name'), m = el('span', 'story-meta');
    n.textContent = name; m.textContent = meta;
    text.appendChild(n); text.appendChild(m); b.appendChild(avatar); b.appendChild(text);
    b.addEventListener('click', (event) => { if (event.isTrusted) { cleared = false; selected = r.ref; paintSelection(); } });
    return b;
  };
  const render = (list) => {
    const focused = nodes().find((n) => n === document.activeElement)?.dataset.ref;
    shown = list;
    fresh.textContent = ''; seen.textContent = '';
    for (const r of list) (r.section === 'new' ? fresh : seen).appendChild(row(r));
    if (!list.some((r) => r.ref === selected)) selected = null;
    if (selected === null && !cleared && document.body.dataset.view === 'stories') selectFirstNew(); else paintSelection();
    if (focused && document.body.dataset.view === 'stories') nodes().find((n) => n.dataset.ref === focused)?.focus({ preventScroll: true });
    view.dataset.renders = String(++renders);
    announceRows();
  };
  const paintSwitch = () => {
    if (!toggle) return;
    toggle.disabled = busy || !available;
    if (toggle.getAttribute('aria-checked') !== String(enabled)) toggle.setAttribute('aria-checked', String(enabled));
  };
  const read = async (force) => {
    const s = await bridge.invoke('stories.status', {}).catch(() => null);
    available = s !== null;
    if (s === null) {
      enabled = false; setRail(false); paintSwitch();
      if (shown.length) render([]);
      revision = null;
      return;
    }
    enabled = s.enabled === true; setRail(enabled); paintSwitch();
    const n = enabled ? count(s.rows) : 0;
    if (!force && s.revision === revision && n === shown.length && ++polls % 60 !== 0) return;
    const list = await Promise.all(Array.from({ length: n }, (_, index) => bridge.invoke('stories.list', { index }).catch(() => null)));
    // A failed or vanished row invalidates the WHOLE list: the cached rows may have expired or been disabled since status.
    // Clear them now; the next poll takes a fresh snapshot rather than displaying stale data until it succeeds.
    if (list.every((r) => r && r.found === true && typeof r.ref === 'string' && r.ref !== '')) { render(list); revision = s.revision; }
    else { if (shown.length) render([]); revision = null; }
  };
  // View entry, polling and the switch share ONE read chain. A slow reply cannot restore a list cleared by a later reply.
  let reading = null, forcePending = false;
  const refresh = (force = false) => {
    forcePending ||= force;
    if (reading !== null) return reading;
    reading = (async () => {
      do { const forced = forcePending; forcePending = false; await read(forced); } while (forcePending);
    })().finally(() => { reading = null; });
    return reading;
  };
  // The main process does not push: one timer at a time, re-armed after each answer; a hidden page polls nothing.
  let timer = null;
  const schedule = () => {
    if (timer !== null) return;
    timer = setTimeout(() => { timer = null; if (document.hidden) schedule(); else void refresh().then(schedule, schedule); }, 1000);
  };
  new MutationObserver(() => {
    if (document.body.dataset.view !== 'stories') { announce(''); return; }
    selectFirstNew();
    announceRows();
    void refresh(true).then(() => { if (selected === null && !cleared) selectFirstNew(); });
  }).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  // MSGR-23.13-DESKTOP: the viewer moves the selection by writing #stories[data-select] (a shown row's ref, or '' for none);
  // it is taken, then removed. A ref not shown now selects nothing.
  new MutationObserver(() => {
    if (!view.hasAttribute('data-select')) return;
    const want = view.dataset.select;
    view.removeAttribute('data-select');
    selected = shown.some((r) => r.ref === want) ? want : null;
    cleared = selected === null;
    paintSelection();
  }).observe(view, { attributes: true, attributeFilter: ['data-select'] });
  if (settingsButton) {
    settingsButton.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      const settings = by('rail-settings'), nav = by('settings-nav');
      if (settings) settings.click();
      if (nav && document.body.dataset.view === 'settings') nav.dataset.open = 'privacy';
    });
  }
  if (toggle) {
    toggle.addEventListener('click', (event) => {
      if (!event.isTrusted || busy || toggle.disabled) return;
      busy = true; paintSwitch();
      const on = toggle.getAttribute('aria-checked') !== 'true';
      void bridge.invoke('stories.setEnabled', { on }).catch(() => null).then(() => { busy = false; return refresh(true); }).then(paintSwitch, paintSwitch);
    });
  }
  void refresh(true).then(schedule, schedule);
})();
