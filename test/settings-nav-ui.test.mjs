// MSGR-16.12-DESKTOP AC1: every listed Settings section is keyboard / screen-reader reachable and leads to its owning feature;
// the unimplemented ones show an honest unavailable state with no false success action. Through the shipped index.html markup
// and the verbatim settings-nav.js + settings-sections.js (fixtures/settings/settings-ui.mjs); Privacy's read-only values over
// the production dispatcher and the production sync boundary.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { syncBoundary } from '../dist/main/sync-boundary.js';
import { loadSettingsUi } from './fixtures/settings/settings-ui.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
/** The story's sections, in the page's order (MSGR-11.172-DESKTOP), each with the section (and so the owning feature) its entry must reach. */
// MSGR-15.1-DESKTOP: Settings > Profile (profile-edit.js) follows Username, its section right after #username in the page.
const story = [['Linked devices', 'devices'], ['Chat folders', 'folders'], ['Username', 'username'], ['Profile', 'profile'], ['Disappearing messages', 'timers'], ['Appearance', 'appearance'],
  ['Privacy', 'privacy'], ['Notifications', 'notifications'], ['Calls', 'calls'], ['Secure backups', 'backups'], ['Help and About', 'about']];
// MSGR-16.9-DESKTOP: Secure backups stays here: with no backup status (these bridges serve none) it is unavailable with no control;
// its read-only phone-synced values are test/backups-ui.test.mjs's.
// MSGR-16.1-DESKTOP: Privacy is no longer an unavailable, read-only section: privacy.js (test/privacy-ui.test.mjs) shows its four
// changeable settings (#privacy-synced) once synced; only its read-only link previews value is settings-sections.js's. The section
// itself stays data-settings-only (it also holds MSGR-23.4-DESKTOP's local Stories switch).
// MSGR-15.14-DESKTOP: Calls is no longer an unavailable section either: call-settings.js (test/call-settings-ui.test.mjs) lists the pickers.
// MSGR-16.6-DESKTOP: Notifications leaves this list: notification-settings.js (test/notification-settings-ui.test.mjs) shows its content
// radiogroup once main says ready; with no bridge it still says unavailable (asserted below).
const unavailable = ['backups'];
const synced = (state = 'applied', readReceipts = true, linkPreviews = false) => syncBoundary(() => ({
  status: () => ({ state, contacts: 0, groups: 0, conversations: 0, requests: 0, readReceipts, linkPreviews, revision: 0 }), conversations: () => [] }));

test('MSGR-16.12 AC1: the Settings list names every story section, in order, each controlling the section of its owning feature', async () => {
  const ui = await loadSettingsUi();
  assert.deepEqual(ui.navItems().map((b) => [b.textContent, b.getAttribute('data-target')]), story);
  for (const button of ui.navItems()) {
    assert.equal(button.localName, 'button', 'a button, never an in-page link: the window never navigates');
    assert.equal(button.getAttribute('type'), 'button'); assert.equal(button.getAttribute('href'), null);
    assert.equal(button.getAttribute('aria-controls'), button.getAttribute('data-target'));
  }
  // The owning features' existing sections are the targets: Linked devices (MSGR-12.9 settings.js), Chat folders (MSGR-13.4 folders.js),
  // Username (MSGR-16.4 username.js), Disappearing messages (MSGR-14.9 timer.js).
  for (const [id, owner] of [['devices', 'devices-status'], ['folders', 'folders-status'], ['username', 'username-live'], ['timers', 'timers-options']]) {
    assert.ok(ui.by(id).contains(ui.by(owner)), `#${id} is the section ${owner} belongs to`);
  }
  assert.equal(ui.by('settings-nav').getAttribute('aria-labelledby'), 'settings-title');
});

test('MSGR-16.12 AC1: in Settings each entry, activated from the keyboard, moves focus INTO its section (its heading) and marks itself current', async () => {
  const ui = await loadSettingsUi({ bridge: synced() });
  await ui.idle('settings scripts loaded');
  ui.by('username').hidden = false; ui.by('folders').hidden = false; ui.by('timers').hidden = false; // as their scripts show them while linked
  assert.equal(ui.visible(ui.by('settings-nav')), true, 'the list shows in the settings view');
  for (const [label, id] of story) {
    const button = ui.navItems().find((b) => b.textContent === label), section = ui.by(id);
    button.focus();
    ui.click(button); // Enter / Space on a focused button is a trusted click
    const heading = ui.by(section.getAttribute('aria-labelledby'));
    assert.ok(heading && heading.localName === 'h2' && section.contains(heading), `#${id} is labelled by its own heading`);
    assert.equal(ui.document.activeElement, heading, `${label}: focus moved to the section's heading`);
    assert.ok(section.contains(ui.document.activeElement), `${label}: focus is inside #${id}`);
    assert.equal(heading.getAttribute('tabindex'), '-1', `${label}: the heading takes programmatic focus only`);
    assert.equal(ui.visible(section), true, `${label}: the section it landed in is shown`);
    assert.ok(heading.scrolled >= 1, `${label}: scrolled into view`);
    assert.deepEqual(ui.navItems().filter((b) => b.getAttribute('aria-current') === 'true'), [button]);
    assert.equal(ui.by('settings-nav-note').textContent, '');
  }
});

test('MSGR-16.12 AC1: an entry whose section is hidden right now says so in the polite note and moves no focus (Username without a username)', async () => {
  const ui = await loadSettingsUi();
  assert.equal(ui.by('username').hidden, true, 'the shipped #username starts hidden (username.js shows it only for status set)');
  const button = ui.navItems().find((b) => b.textContent === 'Username');
  button.focus();
  ui.click(button);
  assert.equal(ui.document.activeElement, button, 'focus stays on the entry, never on a hidden region');
  const note = ui.by('settings-nav-note');
  assert.equal(note.textContent, 'Username is not available on this computer right now.');
  assert.equal(note.getAttribute('role'), 'status'); assert.equal(note.getAttribute('aria-live'), 'polite');
  ui.by('username').hidden = false;
  ui.click(button);
  assert.equal(ui.document.activeElement, ui.by('username-title'), 'once shown, the same entry lands in it');
  assert.equal(note.textContent, '');
});

test('MSGR-16.12 AC1: a script-made click navigates nowhere; arrows, Home and End move between the entries', async () => {
  const ui = await loadSettingsUi();
  const items = ui.navItems();
  items[0].focus();
  ui.click(items[1], { untrusted: true });
  assert.equal(ui.document.activeElement, items[0]); assert.notEqual(items[1].getAttribute('aria-current'), 'true');
  ui.key(items[0], 'ArrowDown'); assert.equal(ui.document.activeElement, items[1]);
  ui.key(items[1], 'ArrowUp'); assert.equal(ui.document.activeElement, items[0]);
  ui.key(items[0], 'ArrowUp'); assert.equal(ui.document.activeElement, items[0], 'no wrap above the first');
  ui.key(items[0], 'End'); assert.equal(ui.document.activeElement, items[items.length - 1]);
  ui.key(items[items.length - 1], 'Home'); assert.equal(ui.document.activeElement, items[0]);
});

test('MSGR-16.12 AC1 / MSGR-11.172 AC1: opening Settings marks exactly one entry current, the section at the top (Linked devices, not Appearance)', async () => {
  const ui = await loadSettingsUi({ view: 'workspace' });
  ui.setView('settings'); await ui.idle('view moved to settings');
  assert.equal(ui.geometry.scrollTop(), 0, 'Settings opens at the top of the page');
  // Diagnostics, first on the page, has no entry: Linked devices is the first entry section from the top.
  assert.ok(ui.geometry.offsetOf(ui.by('diagnostics-title')) < ui.geometry.offsetOf(ui.by('devices')));
  assert.deepEqual(ui.current(), ['devices']);
  const about = ui.navItems().find((b) => b.textContent === 'Help and About');
  ui.click(about); await ui.idle('activation scrolled');
  assert.equal(ui.geometry.scrollTop(), ui.geometry.scrollMax(), 'Help and About, last on the page, cannot reach the top');
  assert.deepEqual(ui.current(), ['about'], 'the activated entry stays current through its own scroll');
  ui.setView('workspace'); await ui.idle('view moved back'); ui.setView('settings'); await ui.idle('settings reopened');
  const top = ui.navItems().map((b) => b.getAttribute('data-target'))
    .filter((id) => ui.visible(ui.by(id)) && ui.by(id).getBoundingClientRect().top <= 1).at(-1);
  assert.notEqual(top, 'about');
  assert.deepEqual(ui.current(), [top], 'reopening re-derives the section at the top; the activation did not survive leaving Settings');
});

test('MSGR-11.172 AC1: an activation does not survive leaving Settings; reopening at the same position re-derives the section at the top', async () => {
  const ui = await loadSettingsUi({ view: 'workspace' });
  ui.setView('settings'); await ui.idle('settings opened');
  assert.equal(ui.geometry.scrollTop(), 0);
  assert.equal(ui.by('username').hidden, true, '#username hidden (no username)');
  const username = ui.navItems().find((b) => b.getAttribute('data-target') === 'username');
  ui.click(username); await ui.idle('hidden Username activated');
  assert.deepEqual(ui.current(), ['username'], 'the activation marks its own entry while Settings shows');
  ui.setView('workspace'); await ui.idle('left Settings'); ui.setView('settings'); await ui.idle('settings reopened');
  assert.equal(ui.geometry.scrollTop(), 0, 'reopened at the same position the activation left');
  assert.deepEqual(ui.current(), ['devices'], 'Linked devices, the section actually at the top, is current on reopening');
});

test('MSGR-11.172 AC1: after the user scrolls so #appearance is at the top, aria-current moves to its entry (a measured scroll, not presence)', async () => {
  const ui = await loadSettingsUi({ view: 'workspace' });
  ui.setView('settings'); await ui.idle('settings opened');
  assert.deepEqual(ui.current(), ['devices']);
  const appearance = ui.geometry.offsetOf(ui.by('appearance')), privacy = ui.geometry.offsetOf(ui.by('privacy'));
  ui.scrollTo(appearance); await ui.idle('scrolled to Appearance');
  assert.equal(ui.by('appearance').getBoundingClientRect().top, 0, '#appearance is at the top of the viewport');
  assert.deepEqual(ui.current(), ['appearance']);
  // Control: a real scroll that keeps Appearance the section at the top moves nothing.
  ui.scrollTo(appearance + (privacy - appearance) / 2); await ui.idle('scrolled within Appearance');
  assert.ok(ui.by('privacy').getBoundingClientRect().top > 1, 'Privacy has not reached the top');
  assert.deepEqual(ui.current(), ['appearance']);
  ui.scrollTo(privacy); await ui.idle('scrolled to Privacy');
  assert.deepEqual(ui.current(), ['privacy']);
  ui.scrollTo(0); await ui.idle('scrolled back to the top');
  assert.deepEqual(ui.current(), ['devices'], 'back at the top (Diagnostics showing), the first entry section is current again');
  // Outside Settings the column is hidden: a scroll there marks nothing.
  ui.setView('workspace'); await ui.idle('left Settings');
  ui.scrollTo(privacy); await ui.idle('scrolled outside Settings');
  assert.deepEqual(ui.current(), ['devices']);
});

test('MSGR-11.172 AC1: a hidden section is never marked by scrolling; the shown section at the top is, and one entry is always current', async () => {
  const ui = await loadSettingsUi();
  await ui.idle('settings scripts loaded');
  ui.by('timers').hidden = false; // as timer.js shows it while linked; #username stays hidden (no username)
  assert.equal(ui.by('username').hidden, true);
  ui.scrollTo(ui.geometry.offsetOf(ui.by('timers'))); await ui.idle('scrolled to Disappearing messages');
  assert.deepEqual(ui.current(), ['timers']);
  for (let y = 0; y <= ui.geometry.scrollMax(); y += 40) {
    ui.scrollTo(y); await ui.idle(`scrolled to ${y}`);
    const current = ui.current();
    assert.equal(current.length, 1, `exactly one entry current at ${y}`);
    assert.ok(!['username', 'folders'].includes(current[0]), `a hidden section is never current (${current[0]} at ${y})`);
    assert.ok(ui.visible(ui.by(current[0])), `the current entry's section is shown at ${y}`);
  }
});

test('MSGR-11.172 AC2: the column lists its entries in the order of their sections inside main.link-page', async () => {
  const ui = await loadSettingsUi();
  const html = await read('src/renderer/index.html');
  const start = html.indexOf('<main class="link-page">'), end = html.indexOf('</main>', start);
  const at = ui.navItems().map((b) => html.indexOf(`<section id="${b.getAttribute('data-target')}"`, start));
  for (const [i, position] of at.entries()) assert.ok(position > start && position < end, `${ui.navItems()[i].textContent}'s section is inside main.link-page`);
  assert.deepEqual(at, [...at].sort((a, b) => a - b), 'the entries a user sees are the sections in the order they scroll past them');
  // And as measured on the page: with every entry section shown, each next entry's section lies further down.
  for (const id of ['username', 'folders', 'timers']) ui.by(id).hidden = false;
  const tops = ui.navItems().map((b) => ui.geometry.offsetOf(ui.by(b.getAttribute('data-target'))));
  assert.deepEqual(tops, [...tops].sort((a, b) => a - b));
  assert.equal(new Set(tops).size, tops.length);
});

test('MSGR-11.172 AC1: a trusted activation and stories.js\'s #settings-nav[data-open] still mark their entry; the next scroll re-derives', async () => {
  const ui = await loadSettingsUi();
  await ui.idle('settings scripts loaded');
  const privacy = ui.navItems().find((b) => b.getAttribute('data-target') === 'privacy');
  ui.click(privacy); await ui.idle('Privacy activated');
  assert.deepEqual(ui.current(), ['privacy']);
  ui.scrollTo(ui.geometry.offsetOf(ui.by('appearance'))); await ui.idle('scrolled up to Appearance');
  assert.deepEqual(ui.current(), ['appearance'], 'a scroll away from where the activation left the page re-derives');
  ui.by('settings-nav').dataset.open = 'calls'; await ui.idle('data-open Calls');
  assert.deepEqual(ui.current(), ['calls']);
  assert.equal(ui.by('calls').getBoundingClientRect().top, 0, 'Calls was scrolled to the top');
  assert.equal(ui.by('settings-nav').dataset.open, undefined, 'the request was taken');
  ui.scrollTo(ui.geometry.scrollTop() - 100); await ui.idle('scrolled up 100 px');
  assert.deepEqual(ui.current(), ['notifications'], 'scrolled up into Notifications, it is the section at the top');
});

test('MSGR-16.12 AC1: the list and this ticket\'s sections show only in the settings view; the older sections keep their own visibility', async () => {
  const ui = await loadSettingsUi({ view: 'workspace' });
  const own = ['appearance', 'privacy', 'notifications', 'calls', 'backups', 'about'];
  const nav = ui.by('settings-nav'), devices = ui.by('devices');
  assert.equal(nav.hidden, true);
  for (const id of own) assert.equal(ui.by(id).hidden, true, `#${id} hidden outside Settings`);
  ui.setView('settings'); await ui.idle('view moved to settings');
  assert.equal(nav.hidden, false);
  for (const id of own) assert.equal(ui.visible(ui.by(id)), true, `#${id} shown in Settings`);
  assert.equal(devices.hidden, false, 'Linked devices untouched');
  // MSGR-16.1-DESKTOP: Privacy's synced settings keep their own visibility (privacy.js shows them once synced; not loaded here).
  assert.equal(ui.by('privacy-synced').hidden, true);
  ui.setView('workspace'); await ui.idle('view moved back');
  assert.equal(nav.hidden, true);
  for (const id of own) assert.equal(ui.by(id).hidden, true);
});

test('MSGR-16.12 AC1: settings.css really hides the list and the sections ([hidden] beats their display), and lays the list out as the design column', async () => {
  const css = (await read('src/renderer/settings.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(([, sel, body]) => ({ sels: sel.split(',').map((s) => s.trim()), body }));
  const display = (body) => body.match(/(?:^|;)\s*display:\s*([^;]+)/)?.[1].trim();
  assert.equal(display(rules.find((r) => r.sels.includes('.settings-nav')).body), 'flex', 'the column is a flex column');
  for (const sel of ['.settings-nav[hidden]', '.settings-section[hidden]']) {
    assert.ok(rules.some((r) => r.sels.includes(sel) && display(r.body) === 'none'), `${sel} { display: none }`);
  }
  // MSGR-16.5-DESKTOP: type sizes are rem at the reference value under the 16 px default (28 px = 1.75rem, 26 px = 1.625rem), so they scale with the OS text size.
  for (const value of ['--settings-nav-width: 260px', '--settings-title-size: 1.75rem', '--settings-item-height: 48px', '--settings-heading-size: 1.625rem', '--settings-card-radius: 18px']) {
    assert.match(css, new RegExp(value.replace(/[-]/g, '\\-')), `DesktopSettings.dc.html reference value ${value}`);
  }
  const html = await read('src/renderer/index.html');
  assert.ok(html.indexOf('href="./username.css"') < html.indexOf('href="./settings.css"'), 'settings.css is linked, after the other theme files');
});

test('MSGR-16.12 AC1: the settings column stays in view (sticky, its 1 px border), wraps above the sections on a narrow window, and uses only named values', async () => {
  const raw = await read('src/renderer/settings.css'), css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
  const top = css.replace(/@media[^{]*\{(?:[^{}]*\{[^}]*\})*\s*\}/g, '');
  const nav = top.match(/(?:^|\})\s*\.settings-nav\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(nav, /position:\s*sticky/, 'the column is sticky, not absolute');
  // MSGR-11.148-DESKTOP: the reference aside's 1px solid var(--raised) (DesktopSettings.dc.html:29), not --color-line.
  assert.match(nav, /top:\s*0/); assert.match(nav, /border-right:\s*1px solid var\(--color-raised\)/, 'the design column\'s 1 px right border');
  assert.match(top, /main\.link-page\s*>\s*\.settings-nav\s*\{[^}]*grid-row:\s*1 \/ span var\(--settings-nav-span\)/, 'the column spans the stacked sections');
  const media = css.match(/@media\s*\(max-width:\s*(\d+)px\)\s*\{((?:[^{}]*\{[^}]*\})*)\s*\}/);
  assert.ok(media, 'a narrow-window rule exists');
  assert.match(media[2], /grid-template-columns:\s*minmax\(0, 1fr\)/, 'one column: the list wraps above the sections');
  assert.match(media[2], /\.settings-nav\s*\{[^}]*position:\s*static/);
  // Outside :root, every length is a var() (the header's claim): no raw px value in a declaration.
  const rules = top.replace(/:root\s*\{[^}]*\}/, '');
  assert.deepEqual([...rules.matchAll(/(?<![\w-])(\d+)px/g)].filter((m) => m[1] !== '1').map((m) => m[0]), [], 'no raw px outside :root except 1 px hairlines');
  const html = await read('src/renderer/index.html');
  assert.match(html, /Follows your computer’s setting/, 'the design\'s typographic apostrophe');
});

test('MSGR-16.12 AC1: Notifications and Secure backups are honest unavailable states: no enabled control, a stated status, the named gap recorded', async () => {
  const ui = await loadSettingsUi();
  await ui.idle('settings scripts loaded (no bridge)');
  const html = await read('src/renderer/index.html');
  for (const id of unavailable) {
    const section = ui.by(id);
    assert.equal(section.getAttribute('data-state'), 'unavailable', `#${id} data-state`);
    const controls = ui.all(section).filter((n) => ['button', 'input', 'select', 'textarea', 'a'].includes(n.localName));
    assert.deepEqual(controls.filter((n) => !n.disabled), [], `#${id} has no enabled control`);
    const status = ui.by(`${id}-status`);
    assert.ok(status && section.contains(status) && status.getAttribute('role') === 'status' && status.textContent.length > 0, `#${id} states its status`);
  }
  assert.equal(ui.by('notifications').getAttribute('data-state'), 'unavailable', 'MSGR-16.6: without a bridge Notifications says unavailable');
  assert.match(ui.by('notifications-status').textContent, /not available on this computer/);
  assert.deepEqual(ui.all(ui.by('notifications')).filter((n) => n.localName === 'button' && !n.disabled), [], 'MSGR-16.6: and holds no enabled control');
  assert.match(ui.by('backups').textContent, /Recovery key Kept on your phone/);
  // MSGR-16.9-DESKTOP: #backups-status is now the live status line (unavailable here: no bridge); the recovery-key line stays.
  assert.match(ui.by('backups-key').textContent, /never creates or holds a recovery key/);
  for (const id of ['appearance', 'privacy', 'calls', 'backups', 'about']) {
    const at = html.indexOf(`<section id="${id}"`), comment = html.lastIndexOf('<!--', at);
    assert.match(html.slice(comment, at), /^<!-- MSGR-16\.12-DESKTOP [\s\S]*Named gap/, `#${id} records its design source and named gap`);
  }
  // MSGR-16.6-DESKTOP: Notifications is now a content radiogroup (still unavailable, no enabled control, without a bridge) with its named gap recorded.
  const notes = html.slice(html.lastIndexOf('<!--', html.indexOf('<section id="notifications"')), html.indexOf('<section id="notifications"'));
  assert.match(notes, /^<!-- MSGR-16\.6-DESKTOP [\s\S]*Named gap: no Notifications artboard in design\/msgr\/Desktop\.dc\.html \(its only Notifications row is Group details > Mentions only, MSGR-16\.7\)/);
  assert.match(html, /<div id="notifications-options" class="timer-options privacy-options" role="radiogroup" aria-label="Notification content" hidden><\/div>/, 'MSGR-16.6 the radiogroup in the Privacy vocabulary');
  assert.match(html.slice(html.lastIndexOf('<!--', html.indexOf('<section id="about"')), html.indexOf('<section id="about"')), /no Help and About artboard/);
});

test('MSGR-16.12 AC1 / MSGR-23.4: Privacy shows the synced link previews switch read-only from sync.status (unavailable without a bridge, on a refusal or before the state applied) beside the separate local Stories control', async () => {
  for (const [name, bridge, previews] of [['no bridge', 'none', 'Unavailable'], ['refused', 'reject', 'Unavailable'], ['not applied', synced('receiving'), 'Unavailable'],
    ['applied', synced('applied', true, false), 'Off'], ['applied, on', synced('applied', false, true), 'On']]) {
    const ui = await loadSettingsUi({ bridge, scripts: ['settings-nav.js', 'settings-sections.js'] });
    await ui.idle(`privacy read (${name})`);
    // MSGR-16.1-DESKTOP: #privacy's data-state and its synced settings' visibility are privacy.js's; settings-sections.js leaves them as shipped.
    assert.equal(ui.by('privacy').getAttribute('data-state'), 'unsynced', name);
    assert.equal(ui.by('privacy-previews').textContent, previews, name);
    assert.equal(ui.by('privacy-previews').localName, 'span', `${name}: a value, never a control`);
    assert.equal(ui.by('privacy-stories').disabled, true, 'only stories.js may enable its separate local control');
    assert.equal(ui.by('privacy-stories').getAttribute('role'), 'switch');
    assert.match(ui.by('privacy-stories-hint').textContent, /On this computer only/);
    // MSGR-16.9-DESKTOP: beside it, only Secure backups' read-only backups.status.
    assert.deepEqual([...new Set(ui.calls.map((c) => c.channel))].sort(), bridge === 'none' ? [] : ['backups.status', 'sync.status'], `${name}: only the read-only sync.status (and backups.status)`);
  }
});

test('MSGR-16.12 AC1: no false success: every trusted and script-made click or key in the unavailable sections sends nothing and changes nothing', async () => {
  const ui = await loadSettingsUi({ bridge: synced() });
  await ui.idle('settings scripts loaded');
  const before = ui.calls.length;
  const snapshot = () => unavailable.map((id) => [ui.by(id).getAttribute('data-state'), ui.by(id).textContent]);
  const was = snapshot();
  for (const id of unavailable) {
    for (const node of ui.all(ui.by(id))) {
      for (const untrusted of [false, true]) { ui.click(node, { untrusted }); ui.key(node, 'Enter', { untrusted }); ui.key(node, ' ', { untrusted }); }
    }
  }
  await ui.idle('after the clicks');
  assert.equal(ui.calls.length, before, 'no bridge call from any activation');
  assert.deepEqual(snapshot(), was);
});

test('MSGR-16.12 AC1: Appearance is the design\'s Match system / Light / Dark radiogroup over the rail toggle\'s html[data-theme]; trusted choices only, nothing sent', async () => {
  const ui = await loadSettingsUi({ bridge: synced(), scripts: ['settings-nav.js', 'settings-sections.js'] });
  await ui.idle('loaded');
  const sent = ui.calls.length;
  const group = ui.by('appearance-options'), [system, light, dark] = group.children;
  assert.equal(group.getAttribute('role'), 'radiogroup'); assert.equal(group.getAttribute('aria-label'), 'Theme');
  assert.deepEqual(group.children.map((c) => [c.getAttribute('role'), c.attrs['data-theme-choice']]), [['radio', 'system'], ['radio', 'light'], ['radio', 'dark']]);
  const checked = () => group.children.map((c) => c.getAttribute('aria-checked'));
  assert.deepEqual(checked(), ['true', 'false', 'false']);
  ui.click(light, { untrusted: true });
  assert.equal(ui.root.getAttribute('data-theme'), null, 'a script-made click chooses nothing'); assert.deepEqual(checked(), ['true', 'false', 'false']);
  ui.click(light);
  assert.equal(ui.root.getAttribute('data-theme'), 'light'); assert.deepEqual(checked(), ['false', 'true', 'false']);
  // MSGR-16.5-DESKTOP: the rail toggle's label has ONE owner, ui.js (not loaded here), which relabels on any html[data-theme]
  // change (test/appearance-ui.test.mjs measures it); settings-sections.js keeps no copy of that rule.
  assert.equal(ui.rail.getAttribute('aria-label'), 'Switch to light mode', 'settings-sections.js leaves the rail label to ui.js');
  assert.deepEqual(group.children.map((c) => c.getAttribute('tabindex')), ['-1', '0', '-1'], 'one tab stop: the checked card');
  light.focus(); ui.key(light, 'ArrowRight');
  assert.equal(ui.root.getAttribute('data-theme'), 'dark'); assert.equal(ui.document.activeElement, dark);
  ui.click(system);
  assert.equal(ui.root.getAttribute('data-theme'), null, 'Match system removes the override'); assert.deepEqual(checked(), ['true', 'false', 'false']);
  ui.root.setAttribute('data-theme', 'dark'); // the rail toggle writes it
  await ui.idle('rail toggle observed');
  assert.deepEqual(checked(), ['false', 'false', 'true'], 'the group follows the rail toggle');
  // settings-sections.js itself stays authority-free: with appearance.js absent nothing is sent. MSGR-16.5-DESKTOP deliberately
  // revised MSGR-16.12's named gap ("Not saved yet"): appearance.js now saves the choice per computer through appearance.set
  // only (test/appearance-ui.test.mjs). The initial hint is neutral; only an acknowledged save may claim success.
  assert.equal(ui.calls.length, sent, 'settings-sections.js sends nothing itself');
  assert.match(ui.by('appearance').textContent, /Your theme choice applies to this computer only/, 'the initial copy states the per-computer scope');
  assert.doesNotMatch(ui.by('appearance').textContent, /Saved on this computer|app opens with your choice after a restart/, 'no success claim without the persistence script');
  assert.doesNotMatch(ui.by('appearance').textContent, /Not saved yet/);
});
