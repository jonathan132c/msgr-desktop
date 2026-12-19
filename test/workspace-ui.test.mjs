// MSGR-13.1-DESKTOP: the workspace's UI state through the PRODUCTION script (src/renderer/ui.js, loaded verbatim by
// fixtures/workspace/workspace-ui.mjs) and the production markup/theme files. The measured layout itself (column widths,
// slide-over overlap, stacking at 1280/800/600 px) needs a real renderer: test/layout/probe.mjs measures it in Electron
// and workspace-layout.test.mjs gates the retained report.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { loadWorkspaceUi } from './fixtures/workspace/workspace-ui.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
// The design of record's sample chats (design/msgr/Desktop.dc.html), as controlled row data.
const tenants = { title: 'Tenants Union', initials: 'TU', tint: 'orange', kind: 'group', verified: 'true',
  timer: '248 members · disappears after 4 weeks', call: 'Join call · 12', pinned: 'Pinned: General meeting, Thursday 7 pm, lobby', pinnedCount: '1 of 3' };
const mara = { title: 'Mara Okafor', initials: 'MO', tint: 'green', kind: 'direct' };

test('the workspace stays on the link screen until this computer is linked (the Conversations region shows)', async () => {
  const ui = await loadWorkspaceUi();
  assert.equal(ui.body.dataset.view, 'link');
  ui.by('rail-chats').click(); ui.by('rail-settings').click();
  assert.equal(ui.body.dataset.view, 'link', 'the rail cannot open the workspace while unlinked');
  assert.deepEqual(ui.order(ui.page), ['<!--idle-banner-->', 'idle-banner', 'link-layout', '<!--delivery-->', 'delivery', '<!--sync-->', 'sync', '<!--update-->', 'update', '<!--idle-footer-->', 'idle-footer']);
});
test('once linked the workspace shows and the linked-state regions move into the chat list; Settings puts them back in place', async () => {
  const ui = await loadWorkspaceUi();
  ui.by('sync').hidden = false;
  assert.equal(ui.body.dataset.view, 'workspace');
  assert.deepEqual(ui.order(ui.list), ['ws-banner-slot', 'ws-sync-slot', 'chat-rows', 'ws-delivery-slot', 'ws-update-slot', 'ws-footer-slot']);
  assert.deepEqual(['ws-banner-slot', 'ws-sync-slot', 'ws-delivery-slot', 'ws-update-slot', 'ws-footer-slot'].map((id) => ui.order(ui.by(id))),
    [['idle-banner'], ['sync'], ['delivery'], ['update'], ['idle-footer']]);
  assert.equal(ui.by('rail-chats').getAttribute('aria-current'), 'page');
  ui.by('rail-settings').click();
  assert.equal(ui.body.dataset.view, 'settings'); assert.equal(ui.by('rail-settings').getAttribute('aria-current'), 'page');
  assert.equal(ui.by('rail-chats').getAttribute('aria-current'), 'false');
  assert.deepEqual(ui.order(ui.page), ['<!--idle-banner-->', 'idle-banner', 'link-layout', '<!--delivery-->', 'delivery', '<!--sync-->', 'sync', '<!--update-->', 'update', '<!--idle-footer-->', 'idle-footer']);
  ui.by('rail-chats').click();
  assert.equal(ui.body.dataset.view, 'workspace'); assert.deepEqual(ui.order(ui.by('ws-sync-slot')), ['sync']);
});
test('the workspace view is sticky: a hidden Conversations region (a failed poll) does not throw the user back to the link screen', async () => {
  const ui = await loadWorkspaceUi();
  ui.by('sync').hidden = false; ui.by('sync').hidden = true;
  assert.equal(ui.body.dataset.view, 'workspace');
});
// MSGR-11.70-DESKTOP (MSGR-13.1-DESKTOP review nits). The fixture has no layout engine, so visibility is pinned as element
// placement through the production ui.js plus the shipped CSS text that decides it, never as a faked measurement.
const within = (node, ancestor) => { for (let e = node; e; e = e.parentNode) if (e === ancestor) return true; return false; };
test('MSGR-11.70-DESKTOP N1: the Updates region leaves the hidden link page for the chat list in the workspace view, and returns in Settings', async () => {
  const ui = await loadWorkspaceUi();
  const update = ui.by('update'), slot = ui.by('ws-update-slot');
  ui.by('sync').hidden = false;
  assert.equal(ui.body.dataset.view, 'workspace');
  // Node identity, compared as booleans so a failure reports the verdict, not the whole circular fixture tree.
  assert.equal(update.parentNode === slot, true, '#update is moved into #ws-update-slot');
  assert.equal(within(update, ui.page), false, 'no longer under main.link-page, which the workspace view hides');
  ui.by('rail-settings').click();
  assert.equal(update.parentNode === ui.page, true, 'Settings shows it in place again');
  assert.equal(ui.order(ui.page).indexOf('update'), ui.order(ui.page).indexOf('<!--update-->') + 1, 'right after its home marker');
  ui.by('rail-chats').click();
  assert.equal(update.parentNode === slot, true);
  // The shipped markup carries the slot, and the shipped theme explains why the move is needed and when the moved region shows.
  const html = await read('src/renderer/index.html'), css = (await read('src/renderer/workspace.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(html, /<div id="ws-delivery-slot" class="list-slot"><\/div><div id="ws-update-slot" class="list-slot"><\/div><div id="ws-footer-slot"/);
  assert.match(html, /<section id="update" aria-labelledby="update-title">/);
  assert.match(css, /\nbody\[data-view="workspace"\] main\.link-page \{ display: none; \}/, 'the hidden ancestor no descendant rule can reveal');
  // In the chat list it is the update PROMPT: shown while update.js reports a verified offer (ready / installing), else hidden;
  // the full status line stays in Settings.
  assert.match(css, /\n\.chat-list #update:not\(\[data-state="ready"\]\):not\(\[data-state="installing"\]\) \{ display: none; \}/);
  const hiding = [...css.matchAll(/([^{}]*)\{[^}]*display: none;[^}]*\}/g)].map((m) => m[1].trim()).filter((s) => /#update\b|#ws-update-slot/.test(s));
  assert.deepEqual(hiding, ['.chat-list #update:not([data-state="ready"]):not([data-state="installing"])'], 'no other rule hides the moved prompt');
});
test('MSGR-11.70-DESKTOP N2: disabled accent and icon buttons are muted, from tokens only and keyed off :disabled alone', async () => {
  const css = (await read('src/renderer/workspace.css')).replace(/\/\*[\s\S]*?\*\//g, ''), tokens = await read('src/renderer/tokens.css');
  const rule = (selector) => css.match(new RegExp(`\\n${selector.replace(/[.:()]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? null;
  const accent = rule('.button-accent:disabled'), icon = rule('.button-icon:disabled');
  assert.ok(accent !== null && icon !== null, 'both rules exist');
  assert.match(accent, /background: var\(--color-raised\);/); assert.match(accent, /color: var\(--color-muted\);/);
  assert.match(icon, /color: var\(--color-muted\);/);
  for (const body of [accent, icon]) {
    for (const [, value] of body.matchAll(/:\s*([^;]+);/g)) {
      const name = /^var\((--[a-z0-9-]+)\)$/.exec(value.trim())?.[1];
      assert.ok(name && tokens.includes(`${name}: `), `${value} is a tokens.css var()`);
    }
  }
  // Later than the enabled looks of the same specificity (.button-accent.button-icon, .chat-search .button-icon), so they win.
  assert.ok(css.indexOf('\n.button-accent:disabled {') > css.indexOf('\n.button-accent.button-icon {'));
  assert.ok(css.indexOf('\n.button-icon:disabled {') > css.indexOf('\n.chat-search .button-icon {'));
  assert.match(css, /\nbutton:disabled \{ cursor: default; \}/);
  // The placeholder controls the review named carry those classes and start disabled, so the muted look reaches them; the
  // scripts that enable them (compose.js, chats.js, search.js) only drop `disabled`, which lifts it.
  const html = await read('src/renderer/index.html');
  for (const [id, cls] of [['new-message', 'button-accent button-icon'], ['conversation-search', 'button-icon'], ['composer-attach', 'button-icon'], ['composer-send', 'button-accent']]) {
    assert.match(html, new RegExp(`<button id="${id}" class="${cls}"[^>]* disabled[ >]`), id);
  }
});
// MSGR-11.71-DESKTOP N4 (MSGR-13.2-DESKTOP review nit): the workspace showed the message-request count twice, once on
// #chat-requests (chats.js) and once in the Conversations region's applied status line (sync.js: "Your chats from your phone.
// N message requests."). Element-hidden, NOT measured layout: the fixture has no layout engine, so this pins the view ui.js
// sets and the shipped CSS text that hides the line in it; no geometry is claimed.
test('MSGR-11.71-DESKTOP N4: in the workspace view the applied sync status line is hidden (the request count shows once), not while syncing or in Settings', async () => {
  const ui = await loadWorkspaceUi();
  ui.by('sync').hidden = false;
  assert.equal(ui.body.dataset.view, 'workspace', 'ui.js sets the view the rule keys off');
  assert.equal(within(ui.by('sync'), ui.list), true, 'the Conversations region (holding #sync-status) is in the chat list');
  const css = (await read('src/renderer/workspace.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  const hidden = [...css.matchAll(/([^{}]*)\{\s*display: none;\s*\}/g)].flatMap((m) => m[1].split(',').map((s) => s.trim()));
  assert.deepEqual(hidden.filter((s) => /#sync-status\b/.test(s)), ['body[data-view="workspace"] #sync[data-state="applied"] #sync-status'],
    'hidden only in the workspace view and only once applied (the "Getting your chats" progress line still shows)');
  assert.ok(hidden.includes('body[data-view="workspace"] #sync-list'), 'the plain list stays hidden too');
  assert.equal(hidden.some((s) => /#sync-settings\b|#sync\b(?!-|\[)|#chat-requests\b/.test(s)), false, 'the privacy switches and #chat-requests stay shown');
  // The duplicated count lives only in the applied copy, and sync.js marks the region applied with it.
  const html = await read('src/renderer/index.html'), sync = await read('src/renderer/sync.js');
  assert.match(html, /<section id="sync" [^>]*><h2 id="sync-title">Conversations<\/h2>\n<p id="sync-status" role="status" aria-live="polite"><\/p>/);
  assert.match(sync, /s\.state === 'applied' && requests > 0\n\s+\? `\$\{copy\.applied\} \$\{requests\} message/);
  assert.match(sync, /region\.dataset\.state = s\.state;/);
  ui.by('rail-settings').click();
  assert.equal(ui.body.dataset.view, 'settings', 'Settings is not the workspace view: the full status line shows there');
});
// MSGR-11.71-DESKTOP N6 (MSGR-13.2-DESKTOP review nit): --ws-badge and --ws-picker-max were invented values. Each is now the
// literal of a retained board export (design/exports), read from the export itself so a drifted value or source goes red.
test('MSGR-11.71-DESKTOP N6: the badge and picker sizes are the board exports\' values, not invented ones', async () => {
  const css = (await read('src/renderer/workspace.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  const value = (name) => css.match(new RegExp(`\\n\\s*${name}: ([^;]+);`))?.[1] ?? null;
  // DesktopInAppNotification.dc.html's chat-row unread badge.
  const toast = await read('design/exports/DesktopInAppNotification.dc.html');
  const badge = /<span style="(min-width: 20px; height: 20px; padding: 0 6px; box-sizing: border-box; border-radius: 10px; background: var\(--accent\); color: var\(--on-accent\); font-size: 12px; font-weight: 600;[^"]*)">\{\{r\.badge\}\}/.exec(toast);
  assert.ok(badge, 'the export carries the unread badge');
  assert.deepEqual([value('--ws-badge'), value('--ws-badge-pad')], ['20px', '6px']);
  const rule = css.match(/\n\.chat-row-badge \{([^}]*)\}/)?.[1] ?? '';
  for (const decl of ['min-width: var(--ws-badge);', 'height: var(--ws-badge);', 'padding: 0 var(--ws-badge-pad);', 'border-radius: calc(var(--ws-badge) / 2);',
    'background: var(--color-accent-fade);', 'color: var(--color-on-accent);', 'font-size: var(--ws-time-size);', 'font-weight: 600;']) assert.ok(rule.includes(decl), decl);
  assert.equal(value('--ws-time-size'), '0.75rem', 'the 12 px badge text');
  // DesktopAddMembers.dc.html's contact picker list.
  const members = await read('design/exports/DesktopAddMembers.dc.html');
  assert.match(members, /max-height: 440px; overflow-y: auto;/);
  assert.equal(value('--ws-picker-max'), '440px');
  assert.match(css, /\n\.picker-list \{[^}]*max-height: var\(--ws-picker-max\); overflow-y: auto;(?:\s+padding: 1px; margin: -1px;)? +\}/); // MSGR-27.6: the net-zero 1px room for a pressed row's growth
});
// MSGR-12.13-DESKTOP: with #onboarding on the page, its route decides where the linked signal goes (the regression above
// is the page without it: the workspace opens on the linked signal alone, as before).
test('MSGR-12.13: undecided keeps the link screen; onboarding shows only #onboarding and the rail cannot leave it; done opens the workspace', async () => {
  const ui = await loadWorkspaceUi({ onboarding: true });
  const ob = ui.by('onboarding');
  ui.by('sync').hidden = false;
  assert.equal(ui.body.dataset.view, 'link', 'no route yet: the link screen stays');
  ob.dataset.state = 'undecided';
  assert.equal(ui.body.dataset.view, 'link'); assert.equal(ob.hidden, true);
  ob.dataset.state = 'onboarding';
  assert.equal(ui.body.dataset.view, 'onboarding'); assert.equal(ob.hidden, false);
  assert.deepEqual(ui.order(ui.page), ['<!--idle-banner-->', 'idle-banner', 'link-layout', '<!--delivery-->', 'delivery', '<!--sync-->', 'sync', '<!--update-->', 'update', '<!--idle-footer-->', 'idle-footer'],
    'nothing moved into the chat list');
  ui.by('rail-chats').click(); ui.by('rail-settings').click();
  assert.equal(ui.body.dataset.view, 'onboarding', 'the rail cannot skip onboarding');
  ob.dataset.state = 'done';
  assert.equal(ui.body.dataset.view, 'workspace'); assert.equal(ob.hidden, true);
  assert.deepEqual(ui.order(ui.by('ws-sync-slot')), ['sync']);
  ob.dataset.state = 'onboarding';
  assert.equal(ui.body.dataset.view, 'workspace', 'the workspace stays sticky');
});
test('MSGR-12.13: a done route goes straight to the workspace and never shows #onboarding; not before the linked signal', async () => {
  const ui = await loadWorkspaceUi({ onboarding: true });
  const ob = ui.by('onboarding');
  ob.dataset.state = 'done';
  assert.equal(ui.body.dataset.view, 'link', 'not linked yet');
  ui.by('sync').hidden = false;
  assert.equal(ui.body.dataset.view, 'workspace'); assert.equal(ob.hidden, true);
  ui.by('rail-settings').click(); assert.equal(ui.body.dataset.view, 'settings'); assert.equal(ob.hidden, true);
});
test('selecting a chat opens its conversation and renders the header from the row (name, avatar, verified, timer, call, pinned)', async () => {
  const ui = await loadWorkspaceUi();
  // MSGR-30.3-DESKTOP AC4: the group row carries data-verified="true" here and its header still shows no badge (a group is never
  // verified); a DIRECT verified row (Mara) does show it, and a row that does not carry the flag hides it again.
  const { label } = ui.addRow(tenants); const other = ui.addRow({ ...mara, verified: 'true' }); const third = ui.addRow({ title: 'Dad', initials: 'DK', tint: 'blue', kind: 'direct' });
  label.click();
  assert.equal(ui.workspace.dataset.pane, 'conversation'); assert.equal(ui.workspace.dataset.selected, 'true');
  assert.equal(label.parentNode.getAttribute('aria-selected'), 'true');
  const by = ui.by;
  assert.equal(by('conversation-name').textContent, 'Tenants Union');
  assert.equal(by('conversation-avatar').textContent, 'TU'); assert.equal(by('conversation-avatar').getAttribute('aria-label'), 'Tenants Union');
  assert.equal(by('conversation-avatar').className, 'avatar tint-orange');
  assert.equal(by('conversation-verified').hidden, true, 'MSGR-30.3 AC4: a group header never shows the verified badge, whatever its row says');
  assert.equal(by('conversation-timer').textContent, tenants.timer); assert.equal(by('conversation-timer-line').hidden, false);
  assert.equal(by('conversation-call').textContent, 'Join call · 12'); assert.equal(by('conversation-call').hidden, false);
  assert.equal(by('conversation-pinned-text').textContent, tenants.pinned); assert.equal(by('conversation-pinned-count').textContent, '1 of 3');
  assert.equal(by('conversation-pinned').hidden, false);
  assert.equal(by('composer-field').getAttribute('aria-label'), 'Message Tenants Union'); assert.equal(by('details-title').textContent, 'Group details');
  other.row.click();
  assert.equal(label.parentNode.getAttribute('aria-selected'), 'false'); assert.equal(other.row.getAttribute('aria-selected'), 'true');
  assert.equal(by('conversation-name').textContent, 'Mara Okafor'); assert.equal(by('conversation-avatar').className, 'avatar tint-green');
  assert.equal(by('conversation-verified').hidden, false, 'MSGR-30.3 AC3: a direct verified row shows the header badge');
  assert.deepEqual([by('conversation-timer-line').hidden, by('conversation-call').hidden, by('conversation-pinned').hidden],
    [true, true, true], 'state a row does not carry is hidden, never carried over');
  assert.equal(by('details-title').textContent, 'Details');
  third.row.click();
  assert.equal(by('conversation-verified').hidden, true, 'a direct row that is not verified hides the badge again, never carried over');
});
test('MSGR-30.3 AC3 / AC4: the header badge follows the row\'s data-verified for a DIRECT chat only; a group row that says verified (or a row naming no kind) shows none', async () => {
  const ui = await loadWorkspaceUi();
  const group = ui.addRow(tenants), direct = ui.addRow({ ...mara, verified: 'true' }), plain = ui.addRow(mara), unkinded = ui.addRow({ title: 'Odd', initials: 'OD', tint: '', verified: 'true' });
  const hidden = () => ui.by('conversation-verified').hidden;
  const shows = [];
  for (const { row } of [group, direct, plain, unkinded, direct]) { row.click(); shows.push(hidden()); }
  assert.deepEqual(shows, [true, false, true, true, false], 'group: hidden, verified direct: shown, unverified direct: hidden, no kind: hidden, verified direct again: shown');
});
test('Back returns to the list without losing the selection, and re-entering shows the same conversation', async () => {
  const ui = await loadWorkspaceUi();
  ui.addRow(mara); const { row } = ui.addRow(tenants); ui.addRow({ title: 'Dad', initials: 'DK', tint: 'blue' });
  row.click(); ui.by('conversation-back').click();
  assert.equal(ui.workspace.dataset.pane, 'list');
  assert.equal(row.getAttribute('aria-selected'), 'true'); assert.equal(ui.focused(), row, 'focus returns to the selected row');
  assert.equal(ui.by('conversation-name').textContent, 'Tenants Union');
  row.click();
  assert.equal(ui.workspace.dataset.pane, 'conversation'); assert.equal(ui.by('conversation-name').textContent, 'Tenants Union');
});
test('a click outside a row, or on a row that is not in the chat list, selects nothing', async () => {
  const ui = await loadWorkspaceUi();
  ui.by('chat-rows').click();
  assert.equal(ui.workspace.dataset.pane, 'list'); assert.equal(ui.workspace.dataset.selected, undefined);
});
test('details start open where they are a column (>= 900 px) and closed where they would cover the conversation', async () => {
  const wide = await loadWorkspaceUi({ wide: true });
  assert.equal(wide.workspace.dataset.details, 'open'); assert.equal(wide.by('details-toggle').getAttribute('aria-expanded'), 'true');
  const narrow = await loadWorkspaceUi({ wide: false });
  assert.equal(narrow.workspace.dataset.details, 'closed'); assert.equal(narrow.by('details-toggle').getAttribute('aria-expanded'), 'false');
});
test('the details toggle collapses and restores the details; the slide-over close button closes them', async () => {
  const ui = await loadWorkspaceUi();
  ui.by('details-toggle').click();
  assert.equal(ui.workspace.dataset.details, 'closed'); assert.equal(ui.by('details-toggle').getAttribute('aria-expanded'), 'false');
  ui.by('details-toggle').click();
  assert.equal(ui.workspace.dataset.details, 'open'); assert.equal(ui.by('details-toggle').getAttribute('aria-expanded'), 'true');
  ui.by('details-close').click();
  assert.equal(ui.workspace.dataset.details, 'closed');
});
test('below 640 px, Back closes an open details slide-over, so it never covers the returned list', async () => {
  const ui = await loadWorkspaceUi({ wide: false, stacked: true });
  const { row } = ui.addRow(tenants);
  row.click(); ui.by('details-toggle').click();
  assert.equal(ui.workspace.dataset.details, 'open');
  ui.by('conversation-back').click();
  assert.equal(ui.workspace.dataset.pane, 'list'); assert.equal(ui.workspace.dataset.details, 'closed');
  assert.equal(ui.by('details-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(row.getAttribute('aria-selected'), 'true', 'the selection still survives Back');
});
test('the details default follows a resize across 900 px: closed when they would become a slide-over, open when they become a column', async () => {
  const ui = await loadWorkspaceUi({ wide: true });
  ui.setMedia('(min-width: 900px)', false);
  assert.equal(ui.workspace.dataset.details, 'closed'); assert.equal(ui.by('details-toggle').getAttribute('aria-expanded'), 'false');
  ui.setMedia('(min-width: 900px)', true);
  assert.equal(ui.workspace.dataset.details, 'open'); assert.equal(ui.by('details-toggle').getAttribute('aria-expanded'), 'true');
  const narrow = await loadWorkspaceUi({ wide: false });
  narrow.setMedia('(min-width: 900px)', true);
  assert.equal(narrow.workspace.dataset.details, 'open', 'a window that started narrow gets the column once widened');
});
test('below 640 px, opening a chat moves focus into the conversation (Back), since the focused row is hidden', async () => {
  const ui = await loadWorkspaceUi({ wide: false, stacked: true });
  const { row } = ui.addRow(tenants);
  row.click();
  assert.equal(ui.focused(), ui.by('conversation-back'));
  const wide = await loadWorkspaceUi({ wide: true });
  const other = wide.addRow(tenants).row; other.focus(); other.click();
  assert.equal(wide.focused(), other, 'side by side the row stays visible, so focus stays on it');
});
test('before a chat is selected the details are not rendered and the conversation shows a prompt instead of a blank area', async () => {
  const css = await read('src/renderer/workspace.css'); const html = await read('src/renderer/index.html');
  assert.match(css, /\.workspace:not\(\[data-selected\]\) \.details \{ display: none; \}/);
  assert.match(css, /\.workspace:not\(\[data-selected\]\) \.conversation > :not\(\.conversation-empty\) \{ display: none; \}/);
  assert.match(css, /\.workspace\[data-selected\] \.conversation-empty \{ display: none; \}/);
  assert.match(html, /<p class="conversation-empty"[^>]*>Select or start a new conversation<\/p>/);
});
test('the theme toggle starts from the OS mode, then switches html[data-theme] and its own label', async () => {
  const dark = await loadWorkspaceUi({ osLight: false });
  assert.equal(dark.by('rail-theme').getAttribute('aria-label'), 'Switch to light mode'); assert.equal(dark.html.dataset.theme, undefined);
  dark.by('rail-theme').click();
  assert.equal(dark.html.dataset.theme, 'light'); assert.equal(dark.by('rail-theme').getAttribute('aria-label'), 'Switch to dark mode');
  dark.by('rail-theme').click();
  assert.equal(dark.html.dataset.theme, 'dark'); assert.equal(dark.by('rail-theme').getAttribute('aria-label'), 'Switch to light mode');
  const light = await loadWorkspaceUi({ osLight: true });
  assert.equal(light.by('rail-theme').getAttribute('aria-label'), 'Switch to dark mode');
  light.by('rail-theme').click(); assert.equal(light.html.dataset.theme, 'dark');
  // MSGR-16.5-DESKTOP: ui.js is the label's one owner; another script's html[data-theme] write (a restore, a Settings choice) relabels it too.
  light.html.dataset.theme = 'light';
  assert.equal(light.by('rail-theme').getAttribute('aria-label'), 'Switch to dark mode', 'relabelled by ui.js on an outside write');
});
test('ui.js has no authority: no bridge, network, storage or HTML injection, and adds no global', async () => {
  const ui = await read('src/renderer/ui.js');
  assert.doesNotMatch(ui, /window\.msgr|invoke\(|fetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|localStorage|sessionStorage|indexedDB|cookie/);
  assert.doesNotMatch(ui, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|import\(/);
  assert.match(ui, /^'use strict';\n/); assert.match(ui, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
});
test('the rail carries Chats, Calls, conditional Stories, the theme toggle, Settings and the profile, each with an accessible label', async () => {
  const html = await read('src/renderer/index.html');
  const rail = html.slice(html.indexOf('<nav id="rail"'), html.indexOf('</nav>'));
  assert.match(rail, /aria-label="App" data-stories="disabled"/, 'Stories starts disabled');
  assert.deepEqual([...rail.matchAll(/<(button|span) id="(rail-[a-z]+)"[^>]*aria-label="([^"]+)"/g)].map((m) => [m[2], m[3]]),
    [['rail-chats', 'Chats'], ['rail-calls', 'Calls'], ['rail-stories', 'Stories'], ['rail-theme', 'Switch to light mode'], ['rail-settings', 'Settings'], ['rail-profile', 'Your profile']]);
  const css = await read('src/renderer/workspace.css');
  assert.match(css, /\.rail\[data-stories="disabled"\] \.rail-stories \{ display: none; \}/, 'disabled Stories is not rendered');
  // The profile lays out the design's centered initials (600, 14 px); MSGR-15.18-DESKTOP profile.js fills them (and the portrait).
  assert.match(css, /\.rail-profile \{[^}]*display: flex;[^}]*align-items: center;[^}]*justify-content: center;[^}]*font-weight: 600;[^}]*font-size: var\(--ws-profile-text\);/);
  assert.match(css, /--ws-profile-text: 0\.875rem;/, '14 px under the 16 px default, scaling with the OS text size (MSGR-16.5-DESKTOP)');
  assert.doesNotMatch(html, /Named gap \(MSGR-13\.1-DESKTOP\): the profile initials/, 'the rail profile is no longer a named gap');
  assert.match(await read('src/renderer/profile.js'), /const rail = by\('rail-profile'\)/, 'profile.js owns the rail profile');
});
test('the conversation header exposes avatar, name, verified state, timer, call, search and the details toggle; details controls are labelled', async () => {
  const html = await read('src/renderer/index.html');
  const header = html.slice(html.indexOf('<header class="conversation-head"'), html.indexOf('</header>'));
  for (const id of ['conversation-back', 'conversation-avatar', 'conversation-name', 'conversation-verified', 'conversation-timer', 'conversation-call', 'conversation-search', 'details-toggle']) {
    assert.match(header, new RegExp(`id="${id}"`), id);
  }
  assert.match(header, /id="conversation-verified"[^>]*aria-label="Verified"/); assert.match(header, /id="conversation-search"[^>]*aria-label="Search in chat"/);
  assert.match(header, /id="details-toggle"[^>]*aria-controls="details" aria-expanded="true"/);
  assert.match(html, /id="details-close"[^>]*aria-label="Close details" aria-controls="details"/);
  assert.match(html, /<aside id="details" class="details" data-region="details" aria-labelledby="details-title">/);
  // Pinned banner, transcript and composer keep their order under the header (the measured order is in the layout report).
  const order = ['data-region="conversation-header"', 'data-region="pinned"', 'data-region="transcript"', 'data-region="composer"'].map((s) => html.indexOf(s));
  assert.deepEqual([...order].sort((a, b) => a - b), order); assert.ok(order[0] > 0);
});
test('the composer is the workspace\'s one multi-line field (MSGR-14.1-DESKTOP; New story\'s text, MSGR-23.20-DESKTOP, the other); the only other text inputs are the picker filter, the two search fields, the folder names, the profile fields and the story link', async () => {
  const html = await read('src/renderer/index.html');
  // MSGR-14.1-DESKTOP: the composer is a real field (compose.js), the design's 48 px field as a textarea; Send is enabled by
  // compose.js once there is text; Add attachment is disabled in the markup and enabled by compose.js once a chat is open
  // (MSGR-14.10-DESKTOP: attachments-ui.test.mjs), so without the bridge it stays inert.
  assert.deepEqual([...html.matchAll(/<textarea\b[^>]*>/gi)].map((m) => m[0]),
    ['<textarea id="composer-field" class="composer-field" rows="1" maxlength="4096" placeholder="Message" aria-label="Message" autocomplete="off">',
      // MSGR-23.20-DESKTOP: New story's text (story-compose.js; at most 700 characters, sent only through stories.post).
      '<textarea id="story-text" class="story-text-input" maxlength="700" rows="1" placeholder="Type something" aria-label="Story text">']);
  assert.match(html, /<button id="composer-send" class="button-accent" type="button" disabled>Send<\/button>/);
  assert.match(html, /<button id="composer-attach" class="button-icon" type="button" aria-label="Add attachment" disabled>/);
  // MSGR-13.2-DESKTOP adds the New message picker's local contact filter (chats.js; never sent); MSGR-13.3-DESKTOP the
  // on-device search fields (search.js; answered in the main process over the encrypted store, never sent).
  // MSGR-13.4-DESKTOP adds Settings > Chat folders' rename and new-folder name fields
  // (folders.js; the name leaves only inside the sealed own-device folderSync).
  assert.deepEqual([...html.matchAll(/<input\b[^>]*>/gi)].map((m) => m[0]), ['<input id="picker-filter" class="picker-filter" type="text" autocomplete="off" spellcheck="false" aria-label="Find a contact on this device" aria-controls="picker-list">',
    // MSGR-15.3-DESKTOP: New group's name and local contact filter (groups.js; the name leaves only sealed under the group key, the filter never).
    '<input id="group-create-name" class="group-field" type="text" maxlength="4096" autocomplete="off" spellcheck="false" placeholder="Group name" aria-label="Group name">',
    '<input id="group-create-filter" class="group-search-field" type="search" autocomplete="off" spellcheck="false" placeholder="Search name or username" aria-label="Search name or username" aria-controls="group-create-list">',
    '<input id="search-field" class="list-search-field" type="search" placeholder="Search on this device" aria-label="Search on this device" autocomplete="off" spellcheck="false" aria-controls="search-results">',
    '<input id="chat-search-field" class="chat-search-field" type="search" placeholder="Search in this chat" aria-label="Search in this chat" autocomplete="off" spellcheck="false">',
    // MSGR-18.6-DESKTOP: the contact profile's nickname field (contact-profile.js; saved in main, synced sealed to own devices only).
    '<input id="nickname-field" class="cp-input" type="text" autocomplete="off" spellcheck="false" aria-describedby="nickname-count">',
    // MSGR-15.3-DESKTOP: a group's name / description in the details panel's edit (groups.js; shown only for canEdit, sealed in main).
    '<input id="group-edit-name" class="group-field" type="text" maxlength="4096" autocomplete="off" spellcheck="false">',
    '<input id="group-edit-about" class="group-field" type="text" maxlength="4096" autocomplete="off" spellcheck="false">',
    // MSGR-15.5-DESKTOP: the admin's invite link, read-only and shown only while this computer minted an enabled link (group-invite.js).
    '<input id="group-invite-link" class="group-field" type="text" readonly spellcheck="false" aria-labelledby="group-invite-title" hidden>',
    // MSGR-23.7-DESKTOP: the story viewer's Reply field (story-viewer.js; the text leaves only through stories.reply, sealed 1:1 to the story's author).
    '<input id="story-reply" class="dsv-reply-field" type="text" autocomplete="off" spellcheck="true" maxlength="4096" aria-label="Reply to this story" placeholder="Reply…" aria-keyshortcuts="R">',
    // MSGR-12.13-DESKTOP: onboarding's username field (onboarding.js; the nickname leaves only through onboarding.username to
    // the main process, which asks the server; shown only in the onboarding view).
    '<input id="onboarding-name" class="onboarding-input" type="text" maxlength="32" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="yourname" aria-describedby="onboarding-help">',
    // MSGR-15.1-DESKTOP: onboarding step 2's profile fields (profile-edit.js; name and about leave only through
    // profiles.editSave to the main process, which seals them with profile-codec.ts before anything is sent; MSGR-11.206-DESKTOP:
    // First / Last carry no maxlength, as the artboard).
    '<input id="ob-profile-first" class="profile-edit-input" type="text" autocomplete="given-name">',
    '<input id="ob-profile-last" class="profile-edit-input" type="text" autocomplete="family-name">',
    '<input id="ob-profile-about" class="profile-edit-input" type="text" maxlength="140" placeholder="Floor 3 rep, coffee person">',
    '<input type="checkbox" id="diagnostics-opt-in" disabled>',
    // MSGR-20.6-DESKTOP: Settings > Sounds' Message sounds checkbox (sounds-settings.js; this window's storage only, never sent).
    '<input type="checkbox" id="sounds-toggle" checked aria-describedby="sounds-note">',
    '<input id="folders-rename-name" class="folders-field" type="text" maxlength="256" autocomplete="off" spellcheck="false" aria-label="Folder name">',
    '<input id="folders-new-name" class="folders-field" type="text" maxlength="256" autocomplete="off" spellcheck="false" placeholder="Folder name" aria-label="New folder name">',
    // MSGR-16.4-DESKTOP: Settings > Username's field (username.js; the nickname leaves only through username.check to the main
    // process, which asks the server; shown only for an account with a username; MSGR-11.113-DESKTOP: described by its suffix too).
    '<input id="username-input" class="username-input" type="text" maxlength="32" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="username-suffix username-hint">',
    // MSGR-15.1-DESKTOP: Settings > Profile's fields (profile-edit.js; the same profiles.editSave path as onboarding's).
    '<input id="profile-edit-first" class="profile-edit-input" type="text" autocomplete="given-name">',
    '<input id="profile-edit-last" class="profile-edit-input" type="text" autocomplete="family-name">',
    '<input id="profile-edit-about" class="profile-edit-input" type="text" maxlength="140" placeholder="Floor 3 rep, coffee person">',
    // MSGR-15.5-DESKTOP: Join with link's invite link field (group-invite.js; labelled by its <label for>, leaves only through
    // groups.join to the main process, which parses it strictly before any request).
    '<input id="group-join-link" class="group-field" type="text" maxlength="512" autocomplete="off" spellcheck="false" aria-describedby="group-join-note">',
    // MSGR-15.6-DESKTOP: Add members' local name filter (groups-add.js; filters the offered names on this computer, never sent), in the page-level dialog.
    '<input id="group-add-filter" class="group-search-field" type="search" autocomplete="off" spellcheck="false" placeholder="Search name or username" aria-label="Search name or username" aria-controls="group-add-list">',
    // MSGR-23.21-DESKTOP: New story's caption field (story-compose.js; Photo / Video, hidden until media is picked, leaves only through stories.postMedia).
    // The legacy <input type="file"> (story-media-file) is removed: the OS file dialog opens in the main process.
    '<input id="story-media-caption" class="story-media-caption" type="text" maxlength="200" autocomplete="off" placeholder="Add a caption" aria-label="Caption" hidden>',
    // MSGR-23.20-DESKTOP: New story's link field (story-compose.js; https only, leaves only through stories.post to the main process).
    '<input id="story-link-input" class="story-link-input" type="url" placeholder="Paste an https link" aria-label="Link address" aria-describedby="story-link-note">',
    // MSGR-23.22-DESKTOP: New custom list's name field (story-compose.js; a list's own name, leaves only through stories.createList to the main process).
    '<input id="story-list-name" class="story-list-field" type="text" maxlength="256" autocomplete="off" placeholder="List name" aria-label="List name">']);
});
test('workspace.css is the workspace theme file: every color and font is a tokens.css var(), structure is the story\'s 72/320/300 px', async () => {
  // Validate CSS declarations, excluding the artboard's token aliases quoted in comments.
  const css = (await read('src/renderer/workspace.css')).replace(/\/\*[\s\S]*?\*\//g, ''); const tokens = await read('src/renderer/tokens.css');
  assert.doesNotMatch(css, /#[0-9A-Fa-f]{3,8}\b|rgba?\(|hsla?\(|font-family:(?!\s*var\()/);
  const own = new Set([...css.matchAll(/^\s+(--(?:ws|st)-[a-z0-9-]+):/gm)].map((m) => m[1]));
  for (const [, name] of css.matchAll(/var\((--[a-z0-9-]+)\)/g)) assert.ok(own.has(name) || tokens.includes(`${name}: `), name);
  for (const [, name] of css.matchAll(/(?:background|color|border(?:-[a-z]+)?): ([^;]*)/g)) assert.doesNotMatch(name, /#|rgb/);
  assert.match(css, /--ws-rail-width: 72px;/); assert.match(css, /--ws-list-width: 320px;/); assert.match(css, /--ws-details-width: 300px;/);
  assert.match(css, /@media \(max-width: 899\.98px\)/); assert.match(css, /@media \(max-width: 639\.98px\)/);
  // A named value equal to a shared token is that token, never a copied literal that would drift from it.
  assert.match(css, /--ws-rail-item: var\(--size-control-lg\);/); assert.match(css, /--ws-chip-radius: var\(--radius-4\);/);
  assert.match(css, /--ws-avatar-sm: var\(--size-control-sm\);/);
  const html = await read('src/renderer/index.html');
  assert.ok(html.indexOf('href="./link.css"') < html.indexOf('href="./workspace.css"'), 'the workspace theme loads after the shared files');
});
// MSGR-16.5-DESKTOP AC2: type scales with the OS / default text size. Every font size in the screen theme files is relative
// (rem, at the design's value under the 16 px default), never a fixed px: a direct `font-size: Npx`, a `font:` shorthand
// with px, or a custom property that a font-size reads and that is defined in px. tokens.css carries families only.
const themeFiles = (await readdir(new URL('../src/renderer/', import.meta.url))).filter((file) => file.endsWith('.css')).sort();
/** The fixed-px font sizes in `sources` ({file: css}), as `file: declaration`. */
function pxFontSizes(sources) {
  const found = [];
  for (const [file, css] of Object.entries(sources)) {
    for (const m of css.matchAll(/(?:^|[;{\s])(font(?:-size)?\s*:[^;}]*\d(?:\.\d+)?px[^;}]*)/g)) found.push(`${file}: ${m[1].trim()}`);
    const sized = new Set([...css.matchAll(/font(?:-size)?\s*:[^;}]*var\((--[a-z0-9-]+)\)/g)].map((m) => m[1]));
    for (const m of css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]*\d(?:\.\d+)?px[^;]*);/g)) if (sized.has(m[1])) found.push(`${file}: ${m[1]}: ${m[2].trim()}`);
  }
  return found;
}
test('MSGR-16.5 AC2: fonts scale with the OS text size: no screen theme file sizes type in px (planted canaries prove the scan)', async () => {
  // The scan's own red controls: each fixed-px form is caught, the relative forms are not.
  assert.deepEqual(pxFontSizes({ 'canary.css': '.a { font-size: 13px; }\n.b { font: 600 14px/1.2 var(--font-body); }\n:root { --c-size: 12px; }\n.c { font-size: var(--c-size); }' }),
    ['canary.css: font-size: 13px', 'canary.css: font: 600 14px/1.2 var(--font-body)', 'canary.css: --c-size: 12px']);
  assert.deepEqual(pxFontSizes({ 'ok.css': ':root { --d-size: 0.8125rem; --gap: 12px; }\n.d { font-size: var(--d-size); gap: var(--gap); }\n.e { font: inherit; }' }), []);
  const sources = Object.fromEntries(await Promise.all(themeFiles.map(async (f) => [f, await read(`src/renderer/${f}`)])));
  assert.deepEqual(pxFontSizes(sources), []);
  const tokens = await read('src/renderer/tokens.css');
  assert.doesNotMatch(tokens, /font-size|--font-size/, 'tokens.css carries font families only (no fixed type scale to bypass)');
});
test('MSGR-16.5 AC2: no component overrides a shared token with a raw colour: a literal appears only as a named theme value (--name: ...) of its one theme file', async () => {
  const literal = /#[0-9A-Fa-f]{3,8}\b|rgba?\(|hsla?\(/;
  const offenders = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '').split(/[;{}]/).map((d) => d.trim()).filter((d) => literal.test(d) && !/^--[a-z0-9-]+\s*:/.test(d));
  assert.deepEqual(offenders('.x { color: #fff; } :root { --ok: #000; }'), ['color: #fff'], 'planted canary: a component literal is caught, a named value is not');
  for (const file of themeFiles) assert.deepEqual(offenders(await read(`src/renderer/${file}`)), [], file);
});
test('MSGR-16.5 AC2: the shell, workspace and settings theme files hold no colour literal at all; the Appearance previews read the shared tokens\' mode-fixed names', async () => {
  const literal = /#[0-9A-Fa-f]{3,8}\b|rgba?\(|hsla?\(/;
  for (const file of ['shell.css', 'workspace.css', 'settings.css']) assert.doesNotMatch((await read(`src/renderer/${file}`)).replace(/\/\*[\s\S]*?\*\//g, ''), literal, file);
  const css = await read('src/renderer/settings.css'); const tokens = await read('src/renderer/tokens.css');
  // MSGR-27.16-DESKTOP: the previews' sent bubble reads the mode's accent FADE.
  for (const [mode, part, token] of [['light', 'bg', 'bg'], ['light', 'accent', 'accent-fade'], ['dark', 'bg', 'bg'], ['dark', 'accent', 'accent-fade']]) {
    assert.match(css, new RegExp(`--settings-preview-${mode}-${part}: var\\(--${mode}-color-${token}\\);`), `${mode} ${part}`);
    assert.ok(tokens.includes(`--${mode}-color-${token}: `), `tokens.css defines --${mode}-color-${token}`);
  }
});
// MSGR-21.3-DESKTOP: the board's MessageMotion.dc.html keyframes (design of record, claude.ai artifact JFYEPyG36XYffcSr2oavRU)
// in the ONE theme file: its numbers below are the artboard's (.send-in / .recv-in / .row-grow / .typing-out / fade-only and the
// prototype notes: 380 ms, 340 ms, 140 ms, bursts 70 ms apart, reduced motion "A 150 ms fade only").
test('MSGR-21.3 AC3 workspace.css carries the five motion keyframes with the artboard\'s durations and curves, var() colours and radii, #transcript-only rules and the reduced-motion mapping', async () => {
  const css = await read('src/renderer/workspace.css'), tokens = await read('src/renderer/tokens.css'), search = await read('src/renderer/search.js');
  /** The body of `@keyframes name { ... }` (balanced braces), or null. */
  const keyframes = (name) => {
    const at = css.indexOf(`@keyframes ${name} {`);
    if (at < 0) return null;
    let depth = 0;
    for (let i = css.indexOf('{', at); i < css.length; i++) { if (css[i] === '{') depth++; else if (css[i] === '}' && --depth === 0) return css.slice(css.indexOf('{', at) + 1, i); }
    return null;
  };
  const frames = Object.fromEntries(['send-in', 'recv-in', 'row-grow', 'typing-out', 'fade-only'].map((n) => [n, keyframes(n)]));
  for (const [name, body] of Object.entries(frames)) assert.ok(body !== null, `@keyframes ${name}`);
  // The named reference values, exactly the artboard's.
  for (const [name, value] of [['--ws-send-in-time', '380ms'], ['--ws-send-in-ease', 'cubic-bezier(.2,.9,.25,1.12)'], ['--ws-recv-in-time', '340ms'],
    ['--ws-recv-in-ease', 'cubic-bezier(.2,.9,.25,1.1)'], ['--ws-row-grow-time', '280ms'], ['--ws-row-grow-ease', 'cubic-bezier(.2,.8,.2,1)'], ['--ws-row-grow-max', '240px'],
    ['--ws-typing-out-time', '140ms'], ['--ws-typing-out-lift', '-6px'], ['--ws-fade-only-time', '150ms'], ['--ws-arrive-stagger', '70ms']]) {
    assert.match(css, new RegExp(`\\n {2}${name}: ${value.replace(/[.()]/g, '\\$&')};`), name);
  }
  // The keyframes' geometry as the artboard draws it: colours and the exact 15 px radius all come from tokens.css.
  assert.match(tokens, /--radius-control: 15px;/);
  assert.doesNotMatch(css, /--radius-control\s*:|--ws-send-in-radius\s*:/, 'the starting radius is owned by tokens.css');
  assert.match(frames['send-in'], /0% \{ transform: translate\(-56px, 74px\) scale\(\.9, \.82\); background: linear-gradient\(135deg, var\(--color-surface\) 0%, var\(--color-surface\) 100%\); color: var\(--color-text\); border-radius: var\(--radius-control\); opacity: \.9; \}/);
  // MSGR-27.16-DESKTOP: it settles as the sent bubble now rests, in the accent fade.
  assert.match(frames['send-in'], /55% \{ background: var\(--color-accent-fade\); color: var\(--color-on-accent\); \} 100% \{ transform: none; opacity: 1; \}/);
  assert.match(frames['recv-in'], /0% \{ transform: translateY\(96px\) scale\(\.94\); opacity: 0; \} 35% \{ opacity: 1; \} 100% \{ transform: none; opacity: 1; \}/);
  // The own row is its own padded bubble (content-box), so the start frame also collapses its block padding: it opens from 0.
  assert.match(frames['row-grow'], /from \{ max-height: 0; padding-block: 0; \} to \{ max-height: var\(--ws-row-grow-max\); \}/);
  assert.match(frames['typing-out'], /to \{ opacity: 0; transform: translateY\(var\(--ws-typing-out-lift\)\); \}/);
  assert.match(frames['fade-only'], /from \{ opacity: 0; \} to \{ opacity: 1; \}/);
  for (const body of Object.values(frames)) {
    for (const [, prop, value] of body.matchAll(/(background|color|border-radius|border-color): ([^;]+);/g)) {
      // MSGR-11.226-DESKTOP: a fill may also be the fade's two-stop 135deg gradient shape over tokens (send-in 0%).
      const names = [...value.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((m) => m[1]);
      const shape = value.trim().replace(/var\(--[a-z0-9-]+\)/g, 'V');
      assert.ok(names.length && names.every((name) => tokens.includes(`${name}: `)) && (shape === 'V' || shape === 'linear-gradient(135deg, V 0%, V 100%)'),
        `${prop}: ${value} comes from tokens.css`);
    }
  }
  // Where they play: the ACTIVE transcript's arrivals only, durations and curves by name.
  const rule = (selector) => css.match(new RegExp(`\\n${selector.replace(/[.()[\]>#-]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? '';
  // The start of each arrival is search.js's data-arrive-delay (0 / 70 / 140 ms), read with attr() and inherited by the bubble.
  assert.match(rule('#transcript > [data-arrived]'), /\n {2}--ws-arrive-delay: attr\(data-arrive-delay type\(<time>\), 0ms\);\n/);
  assert.match(rule('#transcript > .msg-own[data-arrived]'), /transform-origin: 100% 100%;\s+animation: send-in var\(--ws-send-in-time\) var\(--ws-send-in-ease\) both, row-grow var\(--ws-row-grow-time\) var\(--ws-row-grow-ease\) backwards; animation-delay: var\(--ws-arrive-delay\);/);
  assert.match(rule('#transcript > .msg[data-arrived]'), /animation: row-grow var\(--ws-row-grow-time\) var\(--ws-row-grow-ease\) backwards; animation-delay: var\(--ws-arrive-delay\);/);
  // row-grow fills backwards only: once it ends its 240 px cap is gone, so a taller row is never clipped while data-arrived stays.
  for (const sel of ['#transcript > .msg-own[data-arrived]', '#transcript > .msg[data-arrived]']) {
    assert.doesNotMatch(rule(sel), /row-grow [^,;]*\b(both|forwards)\b/, `${sel}: row-grow keeps no forwards fill`);
  }
  assert.match(rule('#transcript > .msg[data-arrived] > .msg-bubble'), /transform-origin: 0% 100%; animation: recv-in var\(--ws-recv-in-time\) var\(--ws-recv-in-ease\) both; animation-delay: var\(--ws-arrive-delay\);/);
  assert.match(rule('#typing[data-out]'), /animation: typing-out var\(--ws-typing-out-time\) ease-in both;/);
  const marked = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}\n]*\[data-arrived\][^{}\n]*) \{/g)].flatMap((m) => m[1].split(',').map((s) => s.trim()));
  assert.ok(marked.length >= 3 && marked.every((s) => s.startsWith('#transcript > ')), `every arrival rule is #transcript-scoped (a preview column never animates): ${marked.join(' | ')}`);
  // Reduced motion: send-in / recv-in become the 150 ms fade, row-grow is off.
  const reduced = css.match(/@media \(prefers-reduced-motion: reduce\) \{\n([\s\S]*?)\n\}/)?.[1] ?? '';
  assert.match(reduced, /\n {2}#transcript > \.msg-own\[data-arrived\], #transcript > \.msg\[data-arrived\] > \.msg-bubble \{ animation: fade-only var\(--ws-fade-only-time\) both; animation-delay: var\(--ws-arrive-delay\); \}/);
  assert.match(reduced, /\n {2}#transcript > \.msg\[data-arrived\] \{ animation: none; \}/);
  assert.ok(css.indexOf('#transcript > .msg-own[data-arrived] {') < css.indexOf('@media (prefers-reduced-motion: reduce)'), 'the reduce block comes later, so it wins');
  // search.js's stagger and typing-out delay are these same values.
  assert.match(search, /const staggerMs = 70, typingOutMs = 140,/);
});
test('the generated tokens.css lets html[data-theme] override the OS mode in both directions, as the design\'s theme root does', async () => {
  const tokens = await read('src/renderer/tokens.css');
  assert.match(tokens, /@media \(prefers-color-scheme: light\) \{\n[^}]*:root:not\(\[data-theme="dark"\]\) \{\n\s+--color-bg: #F7F8F4;/);
  assert.match(tokens, /\n:root\[data-theme="light"\] \{\n {2}--color-bg: #F7F8F4;/);
  assert.match(tokens, /^\/\* Generated[^\n]*\n[^\n]*\n:root \{\n {2}--color-bg: #0F1315;/, 'dark stays the default');
});
