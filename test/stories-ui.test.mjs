// MSGR-23.4-DESKTOP (tests named MSGR-23.4): the Stories rail entry, the list column and the Privacy switch through the shipped
// markup and the verbatim ui.js + settings-nav.js + stories.js over the PRODUCTION dispatcher, stories-boundary.ts and stories.ts
// (fixtures/stories/stories-ui.mjs). Element presence, text and attributes are asserted here; the measured layout (44 px button,
// 360 px column) is pinned below as the shipped theme file's named reference values and measured by `npm run layout`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadStoriesUi, storedStory } from './fixtures/stories/stories-ui.mjs';
import { within } from './fixtures/settings/settings-ui.mjs';
import { storyMediaRef, storyRecordId, storyLifetimeMs, storiesNamespace } from '../dist/main/stories.js';
import { thumbNamespace, thumbRecordId } from '../dist/main/attachment-thumbs.js';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const hour = 3_600_000, NOW = 1_800_000_000_000;
const aci = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [mara, jonas, dad, priya, ines, old] = [1, 2, 3, 4, 5, 6].map(aci), tenants = '77777777-7777-4777-8777-777777777777';
const titles = { direct: new Map([[mara, 'Mara Okafor'], [jonas, 'Jonas Reyes'], [dad, 'Dad'], [priya, 'Priya Lal'], [ines, 'Ines Vidal'], [old, 'Old Friend']]),
  groups: new Map([[tenants, 'Tenants Union']]) };
// AC1 resolves the names from real synced conversation records, without overriding stories.ts's title resolver.
// Different fallback names ensure a resolver that ignores conversation titles fails the exact-name assertions.
const phoneState = JSON.parse(JSON.parse(await read('test/fixtures/sync/ios-vector.json')).snapshot);
const snapshot = { ...phoneState,
  contacts: [...titles.direct.keys()].map((aci, i) => ({ aci, numberHashes: [], username: `contact.${i}` })),
  groups: [{ ...phoneState.groups[0], groupId: tenants, name: 'Fallback group name', members: [{ aci: ines, role: 'member' }] }],
  conversations: [...titles.direct].map(([recipientAci, title], i) => ({ id: `story-direct-${i}`, kind: 'direct', recipientAci, title,
    timerSeconds: 0, pinned: false, blocked: false, requestState: 'accepted' })).concat([
    { id: 'story-group', kind: 'group', groupId: tenants, title: 'Tenants Union', timerSeconds: 0, pinned: false, blocked: false, requestState: 'accepted' }]),
};
/** The ticket's seeded stories (AC1), plus one at exactly 24 h (expired: never rendered). */
const seed = [
  ...[2, 3, 5].map((h) => storedStory({ authorAci: mara, timestamp: NOW - h * hour })),
  storedStory({ authorAci: ines, groupId: tenants, timestamp: NOW - 4 * hour }),
  storedStory({ authorAci: jonas, timestamp: NOW - 7 * hour }),
  storedStory({ authorAci: dad, timestamp: NOW - 9 * hour, viewed: true }),
  ...[20, 21].map((h) => storedStory({ authorAci: priya, timestamp: NOW - h * hour, viewed: true })),
  storedStory({ authorAci: old, timestamp: NOW - 24 * hour }),
];
const rowView = (ui, id) => ui.rows(id).map((b) => [b.children[1].children[0].textContent, b.children[1].children[1].textContent]);

async function opened() {
  const ui = await loadStoriesUi({ seed, snapshot, now: NOW });
  await ui.link();
  assert.equal(ui.body.dataset.view, 'workspace');
  ui.click(ui.by('rail-stories')); await ui.idle('Stories opened');
  return ui;
}

test('MSGR-23.4 AC1: New lists Mara, Tenants Union, Jonas with their exact meta; Viewed lists Dad then Priya; Mara\'s row is current', async () => {
  const ui = await opened();
  assert.equal(ui.body.dataset.view, 'stories');
  assert.equal(ui.visible(ui.by('stories')), true);
  assert.equal(ui.by('rail').dataset.stories, 'enabled');
  assert.deepEqual(rowView(ui, 'stories-new'), [['Mara Okafor', '3 updates · 2 h ago'], ['Tenants Union', 'Group story · 4 h ago'], ['Jonas Reyes', '1 update · 7 h ago']]);
  assert.deepEqual(rowView(ui, 'stories-viewed'), [['Dad', '1 update · 9 h ago'], ['Priya Lal', '2 updates · 20 h ago']]);
  const all = [...ui.rows('stories-new'), ...ui.rows('stories-viewed')];
  assert.deepEqual(all.map((b) => b.getAttribute('aria-current')), ['true', 'false', 'false', 'false', 'false'], 'opening Stories selects the first New row, only it');
  assert.equal(all.some((b) => b.textContent.includes('Old Friend')), false, 'a story at exactly 24 h is expired: never rendered');
});

test('MSGR-23.4 AC1: rows are keyboard-focusable buttons named "View <Name>’s story, <meta>" with aria-hidden rings; the rail entry is current', async () => {
  const ui = await opened();
  const [first, second] = ui.rows('stories-new');
  assert.equal(first.tagName, 'BUTTON'); assert.equal(first.type, 'button');
  assert.equal(first.getAttribute('aria-label'), 'View Mara Okafor’s story, 3 updates · 2 h ago');
  assert.equal(second.getAttribute('aria-label'), 'View Tenants Union’s story, Group story · 4 h ago');
  const [avatar] = first.children;
  assert.equal(avatar.getAttribute('aria-hidden'), 'true');
  assert.equal(avatar.children[0].className, 'story-ring story-ring-new'); assert.equal(avatar.children[0].getAttribute('aria-hidden'), 'true');
  assert.equal(ui.rows('stories-viewed')[0].children[0].children[0].className, 'story-ring story-ring-viewed');
  assert.equal(ui.by('rail-stories').getAttribute('aria-current'), 'page');
  assert.equal(ui.by('rail-chats').getAttribute('aria-current'), 'false');
  // A trusted activation selects a row (only one current); a script-made one does nothing.
  ui.click(second, { untrusted: true });
  assert.equal(first.getAttribute('aria-current'), 'true');
  ui.click(second);
  assert.deepEqual([first.getAttribute('aria-current'), second.getAttribute('aria-current')], ['false', 'true']);
  // No identifier crossed into the page: rows are named by opaque refs only.
  for (const b of [...ui.rows('stories-new'), ...ui.rows('stories-viewed')]) assert.match(b.dataset.ref, /^[0-9a-f]{32}$/);
  assert.equal(JSON.stringify(ui.dom.all(ui.by('stories')).map((n) => n.attrs)).includes(mara), false);
});

test('MSGR-23.4 AC2 (renderer): the rows are re-read and rebuilt once per change revision, never on an unchanged poll', async () => {
  const ui = await opened();
  const renders = () => Number(ui.by('stories').dataset.renders), lists = () => ui.calls.filter((c) => c.channel === 'stories.list').length;
  const r0 = renders(), l0 = lists();
  await ui.tick('unchanged poll');
  assert.equal(renders(), r0); assert.equal(lists(), l0, 'an unchanged revision fetches no rows');
  // One change in the main process (Jonas's only story viewed) = one revision move = one rebuild; Jonas moves to Viewed.
  await ui.stories.markViewed(jonas, NOW - 7 * hour);
  await ui.tick('changed poll');
  assert.equal(renders(), r0 + 1);
  assert.deepEqual(rowView(ui, 'stories-viewed').map(([name]) => name), ['Jonas Reyes', 'Dad', 'Priya Lal']);
  await ui.tick('unchanged again');
  assert.equal(renders(), r0 + 1);
});

test('MSGR-23.4: one persistent polite region announces section counts only while Stories shows', async () => {
  const ui = await opened(), live = ui.by('stories-live');
  assert.equal(live.getAttribute('role'), 'status');
  assert.equal(live.getAttribute('aria-live'), 'polite');
  assert.equal(live.getAttribute('aria-atomic'), 'true');
  assert.equal(ui.visible(live), true, 'never inside a hidden view');
  assert.equal(ui.dom.all(ui.body).filter((n) => n.id === 'stories-live').length, 1);
  assert.equal(live.textContent, 'New: 3. Viewed: 2.');
  await ui.tick('unchanged counts');
  assert.equal(live.textContent, 'New: 3. Viewed: 2.');
  await ui.stories.markViewed(jonas, NOW - 7 * hour);
  await ui.tick('changed section counts');
  assert.equal(live.textContent, 'New: 2. Viewed: 3.');
  ui.click(ui.by('stories-settings')); await ui.idle('leave Stories');
  assert.equal(live.textContent, '');
  assert.equal(ui.visible(live), true);
  await ui.stories.markViewed(mara, NOW - 2 * hour);
  await ui.tick('background update');
  assert.equal(live.textContent, '', 'background rows are never announced');
});

test('MSGR-23.4: a revision refresh keeps keyboard focus on a surviving row across New to Viewed without changing selection', async () => {
  const ui = await opened(), focused = ui.rows('stories-new')[2], ref = focused.dataset.ref;
  focused.focus();
  assert.equal(focused.getAttribute('aria-current'), 'false', 'focus is independent of the selected first row');
  await ui.stories.markViewed(jonas, NOW - 7 * hour);
  await ui.tick('focused story moved to Viewed');
  const survivor = ui.rows('stories-viewed').find((r) => r.dataset.ref === ref);
  assert.ok(survivor); assert.notEqual(survivor, focused, 'the row was rebuilt');
  assert.equal(ui.document.activeElement, survivor, 'focus follows the same row ref into Viewed');
  assert.equal(survivor.getAttribute('aria-current'), 'false');
  assert.equal(ui.rows('stories-new')[0].getAttribute('aria-current'), 'true');
});

test('MSGR-23.4: the periodic age refresh keeps keyboard focus on a surviving row', async () => {
  const ui = await opened(), focused = ui.rows('stories-new')[1], ref = focused.dataset.ref;
  focused.focus();
  const revision = ui.stories.revision(), renders = Number(ui.by('stories').dataset.renders);
  ui.clock.now += hour;
  // Run the renderer's armed poll signals through its minute refresh boundary; no wall-clock sleeps.
  for (let i = 0; i < 60; i++) await ui.tick('age refresh poll');
  const survivor = ui.rows('stories-new').find((r) => r.dataset.ref === ref);
  assert.equal(ui.stories.revision(), revision);
  assert.equal(Number(ui.by('stories').dataset.renders), renders + 1);
  assert.notEqual(survivor, focused, 'unchanged revision still rebuilds once for the new ages');
  assert.equal(survivor.children[1].children[1].textContent, 'Group story · 5 h ago');
  assert.equal(ui.document.activeElement, survivor);
});

test('MSGR-23.4: a refresh does not steal focus from Story settings or another view', async () => {
  const ui = await opened(), settings = ui.by('stories-settings');
  settings.focus();
  await ui.stories.markViewed(jonas, NOW - 7 * hour);
  await ui.tick('revision with focus outside the rows');
  assert.equal(ui.document.activeElement, settings);
  ui.click(settings); await ui.idle('Settings at Privacy');
  const heading = ui.by('privacy-title');
  assert.equal(ui.document.activeElement, heading);
  await ui.stories.markViewed(mara, NOW - 2 * hour);
  await ui.tick('revision while Settings has focus');
  assert.equal(ui.document.activeElement, heading);
});

test('MSGR-23.4 AC2: a main-process expiry changes the rendered count once when the production status revision moves', async () => {
  const ui = await loadStoriesUi({ now: NOW, titles, seed: [21, 22, 23].map((h) => storedStory({ authorAci: mara, timestamp: NOW - h * hour })) });
  await ui.link(); ui.click(ui.by('rail-stories')); await ui.idle('Stories opened before expiry');
  const revision = ui.stories.revision(), renders = Number(ui.by('stories').dataset.renders);
  ui.clock.now += hour;
  assert.equal(await ui.stories.sweep(), 1);
  assert.equal(ui.stories.revision(), revision + 1);
  await ui.tick('expiry revision delivered');
  assert.deepEqual(rowView(ui, 'stories-new'), [['Mara Okafor', '2 updates · 22 h ago']]);
  assert.equal(Number(ui.by('stories').dataset.renders), renders + 1);
  await ui.tick('same expiry revision');
  assert.equal(Number(ui.by('stories').dataset.renders), renders + 1);
});

test('MSGR-23.4: expiry between status and row retrieval clears the invalid snapshot instead of keeping expired rows', async () => {
  let ui, expireOnRead = false;
  ui = await loadStoriesUi({ now: NOW, titles,
    seed: [23, 1].map((h) => storedStory({ authorAci: mara, timestamp: NOW - h * hour })),
    intercept: async (channel) => {
      if (channel === 'stories.list' && expireOnRead) {
        expireOnRead = false;
        ui.clock.now += hour;
        await ui.stories.sweep(); // expires the older story AFTER status derived the snapshot, BEFORE the row is returned
      }
    } });
  await ui.link(); ui.click(ui.by('rail-stories')); await ui.idle('Stories before snapshot invalidation');
  assert.deepEqual(rowView(ui, 'stories-new'), [['Mara Okafor', '2 updates · 1 h ago']]);
  await ui.stories.markViewed(mara, NOW - hour); // causes the next poll to fetch rows
  expireOnRead = true;
  await ui.tick('snapshot expired during retrieval');
  assert.deepEqual(rowView(ui, 'stories-new'), [], 'no expired cached rows remain visible');
  assert.deepEqual(rowView(ui, 'stories-viewed'), [], 'a refused snapshot never applies partially');
  await ui.tick('fresh snapshot after expiry');
  assert.deepEqual(rowView(ui, 'stories-viewed'), [['Mara Okafor', '1 update · 2 h ago']]);
});

test('MSGR-23.4: failed expiry cleanup refreshes a surviving aggregate from New/two updates to Viewed/one on the next poll', async () => {
  const expiring = storedStory({ authorAci: mara, timestamp: NOW - storyLifetimeMs + 1 });
  const ui = await loadStoriesUi({ now: NOW, titles, seed: [expiring, storedStory({ authorAci: mara, timestamp: NOW - hour, viewed: true })] });
  const thumb = thumbRecordId(storyMediaRef(mara, expiring.timestamp));
  await ui.store.put(thumbNamespace, thumb, { pixels: 'quartz-private-thumb' });
  ui.failPut((_ns, id) => id === thumb);
  await ui.stories.start();
  try {
    await ui.link(); ui.click(ui.by('rail-stories')); await ui.idle('Stories before failed expiry cleanup');
    assert.deepEqual(rowView(ui, 'stories-new'), [['Mara Okafor', '2 updates · 1 h ago']]);
    const focused = ui.rows('stories-new')[0], ref = focused.dataset.ref;
    focused.focus();
    const revision = ui.stories.revision(), renders = Number(ui.by('stories').dataset.renders);
    await ui.advance(1); // the armed main-process expiry timer fires, and its thumbnail write fails
    assert.notEqual(ui.store.get(storiesNamespace, storyRecordId(mara, expiring.timestamp)), null, 'cleanup reference survives');
    assert.equal(ui.stories.revision(), revision + 1);
    await ui.tick('first poll after failed expiry cleanup');
    assert.deepEqual(rowView(ui, 'stories-new'), []);
    assert.deepEqual(rowView(ui, 'stories-viewed'), [['Mara Okafor', '1 update · 1 h ago']]);
    const survivor = ui.rows('stories-viewed')[0];
    assert.equal(survivor.dataset.ref, ref); assert.equal(ui.document.activeElement, survivor);
    assert.equal(ui.by('stories-live').textContent, 'New: 0. Viewed: 1.');
    assert.equal(Number(ui.by('stories').dataset.renders), renders + 1);
    const lists = ui.calls.filter((c) => c.channel === 'stories.list').length;
    await ui.tick('unchanged failed-cleanup revision');
    assert.equal(Number(ui.by('stories').dataset.renders), renders + 1);
    ui.failPut(() => false);
    await ui.advance(1000);
    assert.equal(ui.store.get(storiesNamespace, storyRecordId(mara, expiring.timestamp)), null);
    assert.equal(ui.store.get(thumbNamespace, thumb), null);
    assert.equal(ui.stories.revision(), revision + 1, 'cleanup completion does not signal another visible change');
    await ui.tick('cleanup retry completed');
    assert.equal(Number(ui.by('stories').dataset.renders), renders + 1);
    assert.equal(ui.calls.filter((c) => c.channel === 'stories.list').length, lists);
  } finally { ui.stories.stop(); }
});

test('MSGR-23.4 AC5 (renderer): the Privacy switch off hides the rail entry (kept in the DOM) and empties the store; on brings it back', async () => {
  const ui = await opened();
  const toggle = ui.by('privacy-stories'), sets = () => ui.calls.filter((c) => c.channel === 'stories.setEnabled');
  assert.equal(toggle.getAttribute('role'), 'switch'); assert.equal(toggle.disabled, false); assert.equal(toggle.getAttribute('aria-checked'), 'true', 'default on');
  ui.click(toggle, { untrusted: true }); await ui.idle('script-made click');
  assert.deepEqual(sets(), [], 'a script-made click sends nothing');
  ui.click(toggle); await ui.idle('switched off');
  assert.deepEqual(sets().map((c) => c.payload), [{ on: false }], 'ONE stories.setEnabled');
  assert.equal(toggle.getAttribute('aria-checked'), 'false');
  assert.equal(ui.by('rail').dataset.stories, 'disabled');
  assert.equal(ui.by('rail-stories').parentNode, ui.by('rail'), 'hidden by the CSS rule, never removed');
  assert.deepEqual(ui.stories.stored(), [], 'the store holds no stories');
  assert.equal(ui.body.dataset.view, 'workspace', 'Stories was showing: the view returns to the chats');
  ui.click(ui.by('rail-stories')); await ui.idle('entry while disabled');
  assert.equal(ui.body.dataset.view, 'workspace', 'a disabled entry opens nothing');
  ui.click(toggle); await ui.idle('switched on');
  assert.deepEqual(sets().map((c) => c.payload), [{ on: false }, { on: true }]);
  assert.equal(ui.by('rail').dataset.stories, 'enabled', 'the rail entry returns');
  const css = await read('src/renderer/workspace.css');
  assert.match(css, /\.rail\[data-stories="disabled"\] \.rail-stories \{ display: none; \}/);
});

test('MSGR-23.4 AC6: the column carries "Stories", "My story", the phase-2 subtitle and the footer; Story settings opens Settings at Privacy', async () => {
  const ui = await opened();
  assert.equal(ui.by('stories-title').textContent, 'Stories');
  const column = ui.dom.all(ui.by('stories'));
  const textOf = (cls) => column.find((n) => n.className === cls)?.textContent;
  assert.equal(textOf('story-name'), 'My story');
  assert.equal(textOf('stories-mine-sub'), 'Post from your phone. Desktop posting comes in phase 2.');
  assert.equal(textOf('stories-foot'), 'End-to-end encrypted. Stories disappear after 24 hours. Turn Stories off in Settings, Privacy.');
  assert.deepEqual([ui.by('stories-new-title').textContent, ui.by('stories-viewed-title').textContent], ['New', 'Viewed']);
  const button = ui.by('stories-settings');
  assert.equal(button.getAttribute('aria-label'), 'Story settings'); assert.equal(button.tagName, 'BUTTON');
  ui.click(button, { untrusted: true }); await ui.idle('script-made Story settings');
  assert.equal(ui.body.dataset.view, 'stories', 'a script-made click opens nothing');
  ui.click(button); await ui.idle('Story settings');
  assert.equal(ui.body.dataset.view, 'settings');
  const privacyEntry = ui.by('settings-nav').children.find((n) => n.attrs['data-target'] === 'privacy');
  assert.equal(privacyEntry.getAttribute('aria-current'), 'true');
  assert.equal(ui.document.activeElement, ui.by('privacy-title'), 'focus lands on the Privacy heading');
  assert.equal(ui.visible(ui.by('privacy')), true); assert.equal(ui.visible(ui.by('stories')), false);
  assert.equal(ui.by('rail-stories').getAttribute('aria-current'), 'false');
});

test('MSGR-23.4 AC6: the theme file pins the artboard\'s 360 px column, 1 px raised border, 44 px / 15 px Story settings button and the rows', async () => {
  const workspace = await read('src/renderer/workspace.css');
  const css = workspace.slice(workspace.indexOf('/* Stories list (MSGR-23.4-DESKTOP)')).replace(/\/\*[\s\S]*?\*\//g, '');
  for (const pin of [/--st-column-width: 360px;/, /--st-button: 44px;/, /--st-button-radius: 15px;/, /--st-row-height: 64px;/, /--st-avatar: 48px;/,
    /--st-ring-new: 2\.5px;/, /--st-ring-viewed: 2px;/, /--st-ring-mine: 2px;/, /--st-title-size: 1\.75rem;/, /--st-section-size: 0\.75rem;/, /--st-section-tracking: 0\.6px;/,
    /--st-meta-size: 0\.8125rem;/, /--st-viewed-opacity: 0\.8;/, /--st-mine-radius: var\(--radius-3\);/, /--st-row-radius: var\(--radius-2\);/,
    /\.stories-list \{[^}]*border-right: var\(--st-line\) solid var\(--color-raised\);/, /\.stories-settings \{[^}]*width: var\(--st-button\); height: var\(--st-button\);[^}]*border: var\(--st-line\) solid var\(--color-line\);[^}]*border-radius: var\(--st-button-radius\);/,
    /\.story-ring-new \{ border: var\(--st-ring-new\) solid var\(--color-accent\); \}/, /\.story-ring-viewed \{ border: var\(--st-ring-viewed\) solid var\(--color-line-strong\); \}/,
    /\.story-ring-mine \{ border: var\(--st-ring-mine\) dashed var\(--color-line-strong\); \}/, /\.story-row\[aria-current="true"\] \{ background: var\(--color-surface\); \}/,
    /\.stories-section \{[^}]*text-transform: uppercase; color: var\(--color-muted\);/, /\.stories-title \{[^}]*font-family: var\(--font-display\); font-weight: 700;/]) {
    assert.match(css, pin);
  }
  // Every color and font is a tokens.css var(); every other var() a named --st- value of this file.
  const tokens = await read('src/renderer/tokens.css');
  assert.doesNotMatch(css, /#[0-9A-Fa-f]{3,8}\b|rgba?\(|hsla?\(|font-family:(?!\s*var\()/);
  const own = new Set([...css.matchAll(/^\s+(--st-[a-z0-9-]+):/gm)].map((m) => m[1]));
  for (const [, name] of css.matchAll(/var\((--[a-z0-9-]+)\)/g)) assert.ok(own.has(name) || tokens.includes(`${name}: `) || workspace.includes(`${name}: `), name);
  // The selected rail entry: the shared rule gives it the accent-soft ground and the accent icon.
  assert.match(workspace, /\.rail-item\[aria-current="page"\] \{ background: var\(--color-accent-soft\); color: var\(--color-accent\); \}/);
  const html = await read('src/renderer/index.html');
  assert.match(html, /href="\.\/workspace\.css"/, 'the column uses the workspace theme');
  assert.match(html, /<script src="\.\/stories\.js" defer><\/script>/);
});

test('MSGR-23.4: without the bridge Stories stays disabled and nothing throws; stories.js has no other authority', async () => {
  const ui = await loadStoriesUi({ seed, titles, now: NOW, bridge: false });
  await ui.link();
  assert.equal(ui.by('rail').dataset.stories, 'disabled');
  assert.equal(ui.by('privacy-stories').disabled, true, 'the switch stays disabled with no answer');
  ui.click(ui.by('rail-stories')); await ui.idle('no bridge');
  assert.equal(ui.body.dataset.view, 'workspace');
  const source = await read('src/renderer/stories.js');
  assert.doesNotMatch(source, /fetch\(|XMLHttpRequest|WebSocket|localStorage|sessionStorage|indexedDB|innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|import\(/);
  assert.deepEqual([...new Set([...source.matchAll(/invoke\('([a-zA-Z.]+)'/g)].map((m) => m[1]))], ['stories.status', 'stories.list', 'stories.setEnabled']);
  assert.match(source, /^'use strict';\n/); assert.match(source, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
});

test('MSGR-23.4 AC5: repeated trusted activations while the switch is pending send exactly one write', async () => {
  let entered, release;
  const pending = new Promise((resolve) => { entered = resolve; }), gate = new Promise((resolve) => { release = resolve; });
  const ui = await loadStoriesUi({ seed, titles, now: NOW, intercept: async (channel) => {
    if (channel === 'stories.setEnabled') { entered(); await gate; }
  } });
  await ui.link();
  try {
    const toggle = ui.by('privacy-stories');
    ui.click(toggle);
    await within(pending, 'Stories switch write entered');
    ui.click(toggle); ui.click(toggle, { untrusted: true });
    assert.equal(toggle.disabled, true);
    assert.equal(ui.calls.filter((c) => c.channel === 'stories.setEnabled').length, 1);
  } finally { release(); await ui.idle('Stories switch write completed'); }
  assert.equal(ui.by('privacy-stories').getAttribute('aria-checked'), 'false');
});

test('MSGR-23.4: a refused status hides the entry and clears old rows until a new successful answer', async () => {
  let refused = false;
  const ui = await loadStoriesUi({ seed, titles, now: NOW, intercept: (channel) => {
    if (refused && channel === 'stories.status') throw new Error('controlled status refusal');
  } });
  await ui.link(); ui.click(ui.by('rail-stories')); await ui.idle('Stories before refusal');
  assert.equal(ui.rows('stories-new').length, 3);
  refused = true; await ui.tick('refused status');
  assert.equal(ui.by('rail').dataset.stories, 'disabled');
  assert.equal(ui.by('privacy-stories').disabled, true);
  assert.deepEqual(rowView(ui, 'stories-new'), []);
  assert.equal(ui.body.dataset.view, 'workspace');
  refused = false; await ui.tick('status recovered');
  assert.equal(ui.by('rail').dataset.stories, 'enabled');
  assert.equal(ui.by('privacy-stories').disabled, false);
});

// MSGR-11.165-DESKTOP (tests named MSGR-11.165 N4..N7): the renderer / theme nits of MSGR-23.4-DESKTOP. N6 / N7 pin the shipped
// rules (presence and token-true values); this DOM performs no layout, so measured truncation is not claimed here.
test('MSGR-11.165 N4: outside the Stories view an unchanged poll never fans out stories.list, even past a minute; entering refreshes at once', async () => {
  const ui = await opened();
  const renders = () => Number(ui.by('stories').dataset.renders), lists = () => ui.calls.filter((c) => c.channel === 'stories.list').length;
  ui.click(ui.by('rail-chats')); await ui.idle('left Stories');
  assert.equal(ui.body.dataset.view, 'workspace');
  const r0 = renders(), l0 = lists();
  ui.clock.now += hour;
  for (let i = 0; i < 61; i++) await ui.tick('background poll');
  assert.deepEqual([lists() - l0, renders() - r0], [0, 0], 'no per-row fan-out and no rebuild while another view shows');
  ui.click(ui.by('rail-stories')); await ui.idle('Stories entered again');
  assert.equal(renders(), r0 + 1, 'entering Stories rebuilds at once (the view change, not a timer)');
  assert.deepEqual(rowView(ui, 'stories-new')[0], ['Mara Okafor', '3 updates · 3 h ago']);
  // While Stories shows, the minute's age refresh still runs (once within 60 polls).
  ui.clock.now += hour;
  for (let i = 0; i < 60; i++) await ui.tick('in-view poll');
  assert.equal(renders(), r0 + 2);
  assert.deepEqual(rowView(ui, 'stories-new')[0], ['Mara Okafor', '3 updates · 4 h ago']);
});

test('MSGR-11.165 N5: a row\'s initials and tint are chats.js\'s rule asked over msgr:avatar; stories.js keeps no copy', async () => {
  const source = await read('src/renderer/stories.js');
  assert.doesNotMatch(source, /\btints\b|\binitials\s*=\s*\(|'orange'|parseInt\(/, 'no duplicated tint table, initials() or tint derivation');
  assert.match(source, /by\('chat-requests'\)[\s\S]*new CustomEvent\('msgr:avatar'/, 'asks chats.js on #chat-requests, as requests.js does');
  assert.match(await read('src/renderer/chats.js'), /requests\.addEventListener\('msgr:avatar'/, 'chats.js answers on that element');
  const html = await read('src/renderer/index.html');
  assert.ok(html.indexOf('src="./chats.js"') < html.indexOf('src="./stories.js"'), 'chats.js listens before stories.js paints');
  const asked = [];
  const ui = await loadStoriesUi({ seed, snapshot, now: NOW, avatar: (d) => { asked.push({ ref: d.ref, title: d.title }); d.initials = `I:${d.title}`; d.tint = 'green'; } });
  await ui.link(); ui.click(ui.by('rail-stories')); await ui.idle('Stories opened');
  const [first] = ui.rows('stories-new'), ini = first.children[0].children[1];
  assert.deepEqual([ini.textContent, ini.className], ['I:Mara Okafor', 'story-initials tint-green']);
  assert.ok(asked.some((d) => d.ref === first.dataset.ref && d.title === 'Mara Okafor'), 'asked with the row\'s opaque ref and name only');
});

test('MSGR-11.165 N6: the fixed 64 px row truncates its name and meta line with an ellipsis (shipped rules)', async () => {
  const css = (await read('src/renderer/workspace.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  for (const cls of ['story-name', 'story-meta']) {
    assert.match(css, new RegExp(`\\.${cls} \\{[^}]*white-space: nowrap; overflow: hidden; text-overflow: ellipsis; \\}`), cls);
  }
  assert.match(css, /\.story-text \{[^}]*min-width: 0;/, 'the text column may shrink below its content');
});

test('MSGR-11.165 N7: a disabled Stories switch differs from enabled-off using existing tokens only (shipped rules)', async () => {
  const css = (await read('src/renderer/settings.css')).replace(/\/\*[\s\S]*?\*\//g, ''), tokens = await read('src/renderer/tokens.css');
  const track = css.match(/\.settings-switch:disabled \.settings-switch-track \{ background: var\((--[a-z-]+)\); \}/);
  const knob = css.match(/\.settings-switch:disabled \.settings-switch-knob \{ background: var\((--[a-z-]+)\); \}/);
  assert.ok(track && knob, 'disabled track and knob rules');
  assert.deepEqual([track[1], knob[1]], ['--color-raised', '--color-line'], 'differs from enabled-off (--color-line track, --color-muted knob)');
  for (const name of [track[1], knob[1]]) assert.ok(tokens.includes(`${name}: `), `${name} is a tokens.css value`);
  assert.ok(css.indexOf(track[0]) > css.indexOf('.settings-switch[aria-checked="true"] .settings-switch-knob'), 'after the checked rules: holds in either position');
});
