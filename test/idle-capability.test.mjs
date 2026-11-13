// MSGR-12.10-DESKTOP AC1: the footer and the launch UI. Inactivity under 38 days shows the design of record's normal
// footer and no launch warning; from day 38 through expiry the footer changes to the warning (text + data-warn) and the
// launch banner shows on the FIRST answer. Driven through the production registry, idle boundary, dispatcher and footer
// script (src/renderer/footer.js) over the production idle expiry with an injected clock. MSGR-11.117-DESKTOP keeps an
// already-visible banner's countdown current across polls without changing the launch visibility decision.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as idleBoundaryModule from '../dist/main/idle-boundary.js';
import { createIdleExpiry, dayMs, idleUseFormat } from '../dist/main/idle-expiry.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { loadFooterUi } from './fixtures/unlink/footer-ui.mjs';
import { within } from './fixtures/unlink/harness.mjs';

const { idleBoundary } = idleBoundaryModule;
const entry = 'file:///app/dist/renderer/index.html';
const T0 = Date.UTC(2026, 9, 1);
const normal = 'Linked to your phone. This computer unlinks after 45 days without use.';
/** The production idle expiry over one in-memory record, last used at T0, with the wall clock at `now`. */
function production(now, { linked = true } = {}) {
  const clock = { wall: now, mono: 0 };
  let record = { format: idleUseFormat, lastUseAt: T0, highWater: T0 };
  const idle = createIdleExpiry({ linked: () => linked, read: () => structuredClone(record), write: async (r) => { record = r; },
    now: () => clock.wall, monotonic: () => clock.mono, expire: async () => {} });
  const handlers = idleBoundary(() => idle);
  // Explicit arity, not a default parameter: an explicit `undefined` payload must reach the dispatcher as undefined.
  const call = (channel, ...args) => dispatchCapability(handlers,
    { senderUrl: args.length > 1 ? args[1] : entry, entrypoint: entry, channel, payload: args.length > 0 ? args[0] : {} });
  return { clock, idle, handlers, call, record: () => record };
}

test('the registry gains exactly idle.status: no input, a state and whole days left, no timestamp, id or key', () => {
  // Followed only by MSGR-12.12-DESKTOP's read-only delivery.status (test/delivery-capability.test.mjs pins it) and
  // MSGR-12.7-DESKTOP's read-only sync pair and MSGR-11.126-DESKTOP's sync.conversations (test/sync-capability.test.mjs), then
  // MSGR-13.2-DESKTOP's chats.* channels (test/chats-capability.test.mjs).
  const channels = Object.keys(capabilities), at = channels.indexOf('idle.status');
  assert.deepEqual(channels.slice(at, at + 5), ['idle.status', 'delivery.status', 'sync.status', 'sync.conversation', 'sync.conversations']);
  assert.deepEqual(channels.slice(at + 5), ['chats.status', 'chats.list', 'chats.contact', 'chats.start', 'search.run', 'search.result', 'messages.open', 'messages.list',
    'chats.layout', 'chats.setLayout',
    'chats.folders', 'chats.folder', 'chats.folderCreate', 'chats.folderRename', 'chats.folderReorder', 'chats.folderDelete', 'chats.folderMove', 'chats.folderUndo',
    'chats.requests', 'chats.request', 'chats.accept', 'messages.send', 'drafts.get', 'drafts.set',
    'attachments.begin', 'attachments.append', 'attachments.send', 'attachments.pick', 'attachments.save', 'attachments.retry', 'attachments.thumbnail', 'attachments.image', 'attachments.animation',
    'safety.status', 'safety.verify', 'safety.accept', 'messages.openUrl', 'messages.read',
    'typing.set', 'typing.status', 'messages.edit', 'onboarding.status', 'onboarding.username', 'onboarding.claim', 'onboarding.complete',
    'chats.pin', 'chats.delete', 'preview.generate', 'preview.cancel', 'preview.card', 'messages.react', 'messages.pin', 'messages.pins', 'chats.timer', 'chats.setTimer', 'settings.setDefaultTimer', 'chats.report', 'messages.delete', 'username.status', 'username.check', 'username.change', 'username.copyLink', 'username.resetLink', 'chats.blockStatus', 'chats.block', 'chats.unblock', 'about.status', 'about.openLink', 'backups.status', 'profiles.status', 'profiles.details', 'profiles.member', 'profiles.picture']);
  assert.deepEqual(capabilities['idle.status'], { request: {}, response: { schemaVersion: 'number', state: 'string', daysLeft: 'number' } });
  assert.deepEqual(Object.keys(idleBoundaryModule), ['idleBoundary']);
  const handlers = idleBoundary(() => production(T0).idle);
  assert.deepEqual(Object.keys(handlers), ['idle.status']); assert.equal(Object.isFrozen(handlers), true);
});
test('idle.status through the production dispatcher: read-only, refuses any payload or foreign sender', async () => {
  const p = production(T0 + 38 * dayMs);
  assert.deepEqual(await p.call('idle.status'), { schemaVersion: 1, state: 'warning', daysLeft: 7 });
  for (const payload of [null, [], { renew: true }, { now: 1 }, 'x', undefined]) {
    await assert.rejects(p.call('idle.status', payload), /^Error: capability refused$/);
  }
  await assert.rejects(p.call('idle.status', {}, 'https://evil.example/'), /^Error: capability refused$/);
  assert.deepEqual(p.record(), { format: idleUseFormat, lastUseAt: T0, highWater: T0 }, 'a status read renews and writes nothing');
  assert.deepEqual(await production(T0, { linked: false }).call('idle.status'), { schemaVersion: 1, state: 'unlinked', daysLeft: 0 });
});
test('AC1: day 37.999 shows the normal footer of the design of record and no launch warning', async () => {
  const p = production(T0 + 38 * dayMs - 60000);
  const ui = await loadFooterUi((channel) => p.call(channel));
  await ui.rendered(1);
  assert.deepEqual(ui.log[0], { state: 'ok', footerHidden: false, text: normal, warn: undefined, bannerHidden: true, banner: '' });
  assert.deepEqual(ui.calls.map((c) => c.channel), ['idle.status']);
});
test('AC1: from exactly day 38 the launch shows the warning in the footer AND the launch banner, before any timer tick', async () => {
  for (const [days, left] of [[38, 7], [45 - 1 / 1440, 1]]) {
    const p = production(T0 + days * dayMs);
    const ui = await loadFooterUi((channel) => p.call(channel));
    await ui.rendered(1);
    assert.equal(ui.log.length, 1, 'the first answer (the launch), before any tick() ran a poll');
    const shown = ui.log[0];
    assert.equal(shown.state, 'warning'); assert.equal(shown.warn, 'true', 'the footer takes the warning state');
    assert.equal(shown.text, `Linked to your phone. This computer unlinks in ${left === 1 ? '1 day' : `${left} days`} unless it connects to the internet.`);
    assert.notEqual(shown.text, normal);
    assert.equal(shown.bannerHidden, false, 'the launch banner shows');
    assert.match(shown.banner, new RegExp(`unlinks in ${left === 1 ? '1 day' : `${left} days`}`));
  }
});
test('MSGR-11.117: visible banner day count refreshes in one session', async () => {
  const p = production(T0 + 38 * dayMs);
  const ui = await loadFooterUi((channel) => p.call(channel));
  await ui.rendered(1); await ui.scheduled(1);
  const footer = ui.nodes['idle-footer'], banner = ui.nodes['idle-banner'], bannerText = ui.nodes['idle-banner-text'];
  assert.deepEqual(ui.log[0], { state: 'warning', footerHidden: false,
    text: 'Linked to your phone. This computer unlinks in 7 days unless it connects to the internet.', warn: 'true', bannerHidden: false,
    banner: 'This computer has not connected for a while. It unlinks in 7 days unless it connects to the internet; you would then link it again with a new code.' });
  // Observe the live-region write itself, including a successful poll whose count has not changed.
  const writes = []; let current = bannerText.textContent;
  Object.defineProperty(bannerText, 'textContent', { get: () => current, set: (value) => { current = value; writes.push(value); } });
  const sixFooter = 'Linked to your phone. This computer unlinks in 6 days unless it connects to the internet.';
  const sixBanner = 'This computer has not connected for a while. It unlinks in 6 days unless it connects to the internet; you would then link it again with a new code.';
  const oneFooter = 'Linked to your phone. This computer unlinks in 1 day unless it connects to the internet.';
  const oneBanner = 'This computer has not connected for a while. It unlinks in 1 day unless it connects to the internet; you would then link it again with a new code.';
  const expired = 'This computer was not used for 45 days, so it is being unlinked.';
  let renders = 1;
  for (const [day, state, text, copy, writeCount] of [
    [39, 'warning', sixFooter, sixBanner, 1],
    [39, 'warning', sixFooter, sixBanner, 1],
    [44, 'warning', oneFooter, oneBanner, 2],
    [45, 'expired', expired, expired, 3],
  ]) {
    p.clock.wall = T0 + day * dayMs;
    assert.equal(ui.tick(), 1, `day ${day}: the queued production poll runs`);
    renders++; await ui.rendered(renders); await ui.scheduled(renders);
    assert.deepEqual(ui.log[renders - 1], { state, footerHidden: false, text, warn: 'true', bannerHidden: false, banner: copy },
      `day ${day}: the visible banner and footer show the current status in the same session`);
    assert.equal(writes.length, writeCount, `day ${day}: only changed banner text is written`);
    assert.equal(ui.nodes['idle-footer'], footer); assert.equal(ui.nodes['idle-banner'], banner);
    assert.equal(ui.nodes['idle-banner-text'], bannerText, 'the existing banner text node is reused');
    assert.equal(ui.pending(), 1); assert.equal(ui.timers[0].ms, 60000, 'linked polling cadence is preserved');
  }
  assert.deepEqual(writes, [sixBanner, oneBanner, expired]);
});
test('MSGR-11.117: renewal hides the banner without reopening it on later warnings', async () => {
  const p = production(T0 + 38 * dayMs);
  const ui = await loadFooterUi((channel) => p.call(channel));
  await ui.rendered(1); await ui.scheduled(1);
  assert.equal(ui.log[0].bannerHidden, false, 'the first linked warning shows the launch banner');
  await p.idle.recordUse();
  assert.equal(ui.tick(), 1); await ui.rendered(2); await ui.scheduled(2);
  assert.deepEqual([ui.log[1].state, ui.log[1].footerHidden, ui.log[1].text, ui.log[1].warn, ui.log[1].bannerHidden],
    ['ok', false, normal, undefined, true], 'authenticated renewal restores the normal footer and hides the banner');
  p.clock.wall += 38 * dayMs;
  assert.equal(ui.tick(), 1); await ui.rendered(3); await ui.scheduled(3);
  assert.deepEqual([ui.log[2].state, ui.log[2].footerHidden, ui.log[2].text, ui.log[2].warn, ui.log[2].bannerHidden],
    ['warning', false, 'Linked to your phone. This computer unlinks in 7 days unless it connects to the internet.', 'true', true],
    'later warnings update the footer without reopening the launch banner');
});
test('MSGR-11.117: a failed poll hides a shown banner and ends polling', async () => {
  const p = production(T0 + 38 * dayMs);
  const ui = await loadFooterUi(async (channel, n) => {
    if (n > 1) throw new Error('ipc down');
    return p.call(channel);
  });
  await ui.rendered(1); await ui.scheduled(1);
  assert.deepEqual([ui.log[0].state, ui.log[0].footerHidden, ui.log[0].bannerHidden], ['warning', false, false]);
  assert.equal(ui.tick(), 1); await ui.rendered(2);
  // The rejection has rendered; one bounded event-loop turn completes the terminal (non-)schedule.
  await within(new Promise((resolve) => setImmediate(resolve)), 'failed footer poll schedule completed');
  assert.deepEqual([ui.log[1].state, ui.log[1].footerHidden, ui.log[1].text, ui.log[1].warn, ui.log[1].bannerHidden],
    ['unavailable', true, '', undefined, true]);
  assert.equal(ui.pending(), 0, 'the failed poll does not rearm a timer');
  assert.equal(ui.calls.length, 2, 'only the launch request and failed poll ran');
});
test('AC1: a running window crossing day 38 changes the footer (a measured state change), and the launch banner stays a launch signal', async () => {
  const p = production(T0 + 38 * dayMs - 60000);
  const ui = await loadFooterUi((channel) => p.call(channel));
  await ui.rendered(1); await ui.scheduled(1);
  assert.equal(ui.pending(), 1); assert.equal(ui.timers[0].ms, 60000, 'linked: polled once a minute');
  p.clock.wall = T0 + 38 * dayMs;
  assert.equal(ui.tick(), 1); await ui.rendered(2);
  const [before, after] = ui.log;
  assert.deepEqual([before.text, before.warn], [normal, undefined]);
  assert.deepEqual([after.text, after.warn], ['Linked to your phone. This computer unlinks in 7 days unless it connects to the internet.', 'true'],
    'the SAME footer element changed text and state');
  assert.equal(after.footerHidden, false); assert.equal(after.bannerHidden, true, 'a poll does not raise the launch banner');
});
test('AC1 launch race: a window that asks before startup opened the store still raises the launch banner on the first linked answer', async () => {
  const ui = await loadFooterUi(async (channel, n) => (n === 1 ? { schemaVersion: 1, state: 'unlinked', daysLeft: 0 }
    : { schemaVersion: 1, state: 'warning', daysLeft: 3 }));
  await ui.rendered(1); await ui.scheduled(1);
  assert.deepEqual([ui.log[0].footerHidden, ui.log[0].bannerHidden], [true, true], 'not linked yet: nothing shown');
  ui.tick(); await ui.rendered(2); await ui.scheduled(2);
  assert.deepEqual([ui.log[1].footerHidden, ui.log[1].warn, ui.log[1].bannerHidden], [false, 'true', false], 'the first linked answer is the launch');
  assert.match(ui.log[1].banner, /unlinks in 3 days/);
  ui.tick(); await ui.rendered(3);
  assert.equal(ui.log[2].bannerHidden, false, 'still warning: the banner stays until dismissed by a renewal');
});
test('the footer is hidden while unlinked, polls every second, and shows once this window links', async () => {
  const ui = await loadFooterUi(async (channel, n) => ({ schemaVersion: 1, state: n === 1 ? 'unlinked' : 'ok', daysLeft: n === 1 ? 0 : 45 }));
  await ui.rendered(1); await ui.scheduled(1);
  assert.equal(ui.log[0].footerHidden, true); assert.equal(ui.log[0].text, '');
  assert.equal(ui.timers[0].ms, 1000);
  ui.tick(); await ui.rendered(2); await ui.scheduled(2);
  assert.deepEqual([ui.log[1].footerHidden, ui.log[1].text, ui.log[1].bannerHidden], [false, normal, true]);
  assert.equal(ui.timers[0].ms, 60000, 'linked: back to once a minute');
  // Unavailable is terminal: the failed answer renders, and the script then arms nothing. The settle signal for an
  // absence is the bridge call's own rejection having been rendered, then one turn for the (non-)schedule.
  const down = await loadFooterUi(async () => { throw new Error('ipc down'); });
  await down.rendered(1); await new Promise((r) => setImmediate(r));
  assert.equal(down.log[0].footerHidden, true); assert.equal(down.pending(), 0, 'unavailable is terminal');
});
test('the markup holds the footer and launch banner in the BUILT entrypoint, and the script adds no global or HTML sink', async () => {
  const html = await readFile(new URL('../dist/renderer/index.html', import.meta.url), 'utf8');
  assert.match(html, /<script src="\.\/footer\.js" defer><\/script>/);
  assert.match(html, /<div id="idle-footer" class="idle-footer" hidden>.*<span id="idle-footer-text" role="status" aria-live="polite"><\/span><\/div>/);
  assert.match(html, /<div id="idle-banner" class="idle-banner" role="alert" hidden>.*<span id="idle-banner-text"><\/span><\/div>/);
  assert.match(html, /connect-src 'none'/);
  const ui = await readFile(new URL('../src/renderer/footer.js', import.meta.url), 'utf8');
  assert.match(ui, new RegExp(normal.replace(/\./g, '\\.')), 'the design of record\'s footer copy, verbatim');
  assert.doesNotMatch(ui, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket/);
  assert.deepEqual([...ui.matchAll(/invoke\('([^']+)', (\{\})\)/g)].map((m) => [m[1], m[2]]), [['idle.status', '{}']]);
  assert.match(ui, /^'use strict';\n/); assert.match(ui, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
});
test('the footer and banner take every visual value from tokens.css through link.css', async () => {
  const css = await readFile(new URL('../src/renderer/link.css', import.meta.url), 'utf8');
  const tokens = await readFile(new URL('../src/renderer/tokens.css', import.meta.url), 'utf8');
  const block = css.slice(css.indexOf('.idle-footer, .idle-banner {'));
  assert.ok(block.includes('.idle-footer[data-warn]'));
  assert.doesNotMatch(block, /#[0-9A-Fa-f]{3,8}\b|rgba?\(|hsla?\(|font-family:(?!\s*var\()/, 'no literal color or font');
  for (const token of ['--color-surface', '--color-muted', '--radius-3', '--space-3', '--color-accent', '--color-warn', '--color-warn-soft']) {
    assert.ok(block.includes(`var(${token})`), token);
  }
  for (const [, name] of block.matchAll(/var\((--[a-z0-9-]+)\)/g)) assert.ok(tokens.includes(`${name}: `) || css.includes(`${name}: `), name);
});
