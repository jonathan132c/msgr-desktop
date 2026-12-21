// MSGR-15.10-DESKTOP: the shipped call script (src/renderer/call.js) and the shipped preload driven over the shipped markup
// (fixtures/calls/call-ui.mjs), the bridge the production dispatcher over call-boundary.ts and the production call state machine (the
// fixtures/calls/state.mjs ports: a fake host leg that records its camera commands, the fixture clock). The node DOM does no layout;
// the MEASURED proof that the self view stays inside the area and the controls stay hit-testable is the host page's own geometry
// (call-media-host.test.mjs) plus test/layout/call-video.mjs. This suite pins what the card shows and sends, and when.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { callBoundary } from '../dist/main/call-boundary.js';
import { dispatchCapability } from '../dist/main/security.js';
import { loadCallUi } from './fixtures/calls/call-ui.mjs';
import { callFixture, peerAci, rowRef, sdp } from './fixtures/calls/state.mjs';

const entry = 'file:///app/dist/renderer/index.html', callId = '3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e';
const refA = 'a'.repeat(32), refB = 'b'.repeat(32);
const peerView = { schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '', found: true, name: 'Mara Okafor', about: '', members: 0, sharedName: '', username: '', allowsShots: false, revision: 1 };
const devicesView = { schemaVersion: 1, microphoneState: 'unasked', speakerState: 'unasked', cameraState: 'ready', microphones: 0, speakers: 0, cameras: 2,
  microphone: -1, speaker: -1, camera: 1, notice: '', revision: 1 };
// Settings' choice is row 1; the call's own camera (call.status cameraRef) is what the card must show checked.
const rows = [{ schemaVersion: 1, found: true, ref: refA, label: 'Webcam', selected: false }, { schemaVersion: 1, found: true, ref: refB, label: 'External camera', selected: true }];

async function ui({ camera } = {}) {
  const f = callFixture();
  if (camera) f.state.camera = camera;
  const handlers = { ...callBoundary(() => f.call, () => peerView), 'calls.allow': () => ({ schemaVersion: 1, state: 'ready' }),
    'calls.devices': () => devicesView, 'calls.device': ({ index }) => rows[index] ?? { schemaVersion: 1, found: false, ref: '', label: '', selected: false } };
  const u = await loadCallUi({ invoke: (channel, payload, { trustedCall }) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload, trustedCall }) });
  return { f, u };
}
/** A video call placed by the trusted Video call control, answered and connected, the card polled. */
async function connected(t) {
  await t.u.select(t.u.row(rowRef, 'direct'));
  await t.u.click(t.u.by('call-video'));
  t.f.call.received(peerAci, { callId, type: 'answer', video: true, sdp: sdp({ byte: 'CD' }) }, t.f.clock.now);
  await t.f.settle();
  t.f.legs[0].events.state('connected');
  await t.u.tick();
}

test('MSGR-15.10 AC1 Video call shows beside Call for the selected DIRECT chat only; a script-made click sends nothing, a trusted one ONE call.place with video true', async () => {
  const { f, u } = await ui();
  assert.equal(u.video().place, 'hidden', 'no chat selected');
  await u.select(u.row('d'.repeat(32), 'group'));
  assert.equal(u.video().place, 'hidden', 'a group chat has no call here');
  await u.select(u.row(rowRef, 'direct'));
  assert.deepEqual([u.video().place, u.shows().place], ['enabled', 'enabled']);
  await u.click(u.by('call-video'), { untrusted: true });
  assert.deepEqual(u.calls.filter((c) => c.channel === 'call.place'), []);
  await u.click(u.by('call-video'));
  assert.deepEqual(u.calls.filter((c) => c.channel === 'call.place').map((c) => c.payload), [{ ref: rowRef, video: true }]);
  assert.deepEqual(f.sent.map((s) => [s.doc.type, s.doc.video]), [['offer', true]]);
  assert.deepEqual([u.video().place, u.shows().place], ['disabled', 'disabled'], 'one call at a time');
  assert.equal(u.video().area, false, 'no area before the media is connecting');
});

test('MSGR-15.10 AC1 Call places a voice call: video false, and the card shows no video controls', async () => {
  const { f, u } = await ui();
  await u.select(u.row(rowRef, 'direct'));
  await u.click(u.by('call-place'));
  assert.deepEqual(u.calls.filter((c) => c.channel === 'call.place').map((c) => c.payload), [{ ref: rowRef, video: false }]);
  f.call.received(peerAci, { callId, type: 'answer', video: false, sdp: sdp({ byte: 'CD' }) }, f.clock.now);
  await f.settle(); f.legs[0].events.state('connected'); await u.tick();
  assert.deepEqual([u.video().area, u.video().camera, u.video().choose], [false, null, false]);
  assert.equal(f.legs[0].areas.length, 0);
});

test('MSGR-15.10 AC1 the video area is reported for a visible video call only, from its measured rectangle, when it changes; nothing is asked while the page is hidden', async () => {
  const t = await ui();
  let box = { left: 10.4, top: 20.6, width: 300.2, height: 225 };
  t.u.by('call-video-area').getBoundingClientRect = () => box;
  await connected(t);
  assert.equal(t.u.video().area, true);
  assert.deepEqual(t.f.legs[0].areas.at(-1), { x: 10, y: 21, width: 300, height: 225 });
  const reported = t.f.legs[0].areas.length;
  await t.u.tick(); await t.u.tick();
  assert.equal(t.f.legs[0].areas.length, reported, 'an unchanged rectangle is not sent again on every poll');
  box = { left: 10, top: 40, width: 280, height: 210 };
  await t.u.resize();
  assert.equal(t.f.legs[0].areas.length, reported + 1, 'a reflow reports at once, before the next poll');
  assert.deepEqual(t.f.legs[0].areas.at(-1), { x: 10, y: 40, width: 280, height: 210 });
  await t.u.resize();
  assert.equal(t.f.legs[0].areas.length, reported + 1, 'the same rectangle again sends nothing');
  for (let i = 0; i < 5; i++) await t.u.tick();
  assert.equal(t.f.legs[0].areas.length, reported + 2, 'one unchanged re-send per five polls, the backstop that re-attaches the view after a lock');
  t.u.dom.document.hidden = true;
  const asked = t.u.calls.length;
  await t.u.tick();
  assert.equal(t.u.calls.length, asked, 'nothing asked while document.hidden');
});

test('MSGR-15.10 AC1 the camera toggle: a trusted press sends ONE call.camera by the preload, an untrusted one nothing, and the generic bridge refuses the channel', async () => {
  const t = await ui();
  await connected(t);
  assert.deepEqual([t.u.video().camera, t.u.by('call-camera').dataset.camera], ['Turn camera off', 'on']);
  await t.u.click(t.u.by('call-camera'), { untrusted: true });
  assert.deepEqual(t.u.calls.filter((c) => c.channel === 'call.camera'), []);
  await assert.rejects(t.u.window.msgr.invoke('call.camera', { on: false }), /capability refused/);
  await assert.rejects(t.u.window.msgr.invoke('call.switchCamera', { ref: refB }), /capability refused/);
  await t.u.click(t.u.by('call-camera'));
  assert.deepEqual(t.u.calls.filter((c) => c.channel === 'call.camera').map((c) => c.payload), [{ on: false }]);
  assert.deepEqual([t.f.legs[0].cameraCalls.at(-1), t.u.video().camera], [[false, undefined], 'Turn camera on']);
  await t.u.click(t.u.by('call-camera'));
  assert.deepEqual([t.u.calls.filter((c) => c.channel === 'call.camera').map((c) => c.payload).at(-1), t.u.video().camera], [{ on: true }, 'Turn camera off']);
});

test('MSGR-15.10 AC1 a denied or unavailable camera is said beside the state line and the call goes on with its controls', async () => {
  for (const [word, copy] of [['denied', 'Camera access is off'], ['unavailable', 'Camera unavailable']]) {
    const t = await ui({ camera: () => ({ state: word, ref: '' }) });
    await connected(t);
    assert.match(t.u.shows().state, new RegExp(`^On call · ${copy}`), word);
    assert.deepEqual([t.u.shows().mute, t.u.shows().end, t.u.video().area], ['Mute microphone', 'End', true], 'voice controls stay');
    assert.equal(t.f.call.view().state, 'in-call');
  }
  const locked = await ui();
  await connected(locked);
  locked.f.legs[0].events.camera('protected', '');
  await locked.u.tick();
  assert.match(locked.u.shows().state, /Camera stopped while this window was hidden or locked/);
  assert.equal(locked.u.video().camera, 'Turn camera on', 'the user turns it back on');
});

test('MSGR-15.10 AC1 the camera list is for THIS call: opened by the trusted Choose press (the in-context consent), the call\'s own camera checked, a row\'s trusted press switches only this call', async () => {
  const t = await ui();
  await connected(t);
  await t.u.click(t.u.by('call-camera-choose'), { untrusted: true });
  assert.deepEqual(t.u.calls.filter((c) => c.channel === 'calls.allow'), [], 'a script-made click asks for no consent');
  await t.u.click(t.u.by('call-camera-choose'));
  assert.deepEqual(t.u.calls.filter((c) => c.channel === 'calls.allow').map((c) => c.payload), [{ kind: 'camera' }], 'ONE ask, from the trusted press');
  assert.deepEqual([t.u.video().list, t.u.by('call-camera-choose').getAttribute('aria-expanded')], [true, 'true']);
  assert.deepEqual(t.u.video().options, [['Webcam', 'true', refA], ['External camera', 'false', refB]], 'the call\'s own camera is checked, not Settings\' selection');
  const option = t.u.by('call-cameras').children[1];
  await t.u.click(option, { untrusted: true });
  assert.deepEqual(t.u.calls.filter((c) => c.channel === 'call.switchCamera'), []);
  await t.u.click(option);
  assert.deepEqual(t.u.calls.filter((c) => c.channel === 'call.switchCamera').map((c) => c.payload), [{ ref: refB }]);
  assert.deepEqual(t.f.legs[0].cameraCalls.at(-1), [true, refB]);
  assert.deepEqual(t.u.video().options.map((o) => o[1]), ['false', 'true'], 'the checked row follows this call\'s camera');
  assert.deepEqual(t.u.calls.filter((c) => c.channel === 'calls.choose'), [], 'Settings\' choice is never written');
  await t.u.click(t.u.by('call-camera-choose'));
  assert.deepEqual([t.u.video().list, t.u.by('call-camera-choose').getAttribute('aria-expanded')], [false, 'false'], 'the same control closes it');
});

test('MSGR-15.10 review: the camera listbox is ONE Tab stop, opening it focuses this call\'s camera, ArrowUp / ArrowDown move focus, Space picks without scrolling', async () => {
  const t = await ui();
  await connected(t);
  await t.u.click(t.u.by('call-camera-choose'));
  const list = t.u.by('call-cameras'), [a, b] = list.children, stops = () => list.children.map((o) => o.tabIndex);
  assert.deepEqual(stops(), [0, -1], 'only the call\'s own camera is tabbable');
  assert.equal(t.u.dom.document.activeElement, a, 'focus moved into the opened list');
  const down = t.u.dom.dispatch(a, 'keydown', { key: 'ArrowDown' });
  assert.deepEqual([down.defaultPrevented, stops(), t.u.dom.document.activeElement], [true, [-1, 0], b]);
  t.u.dom.dispatch(b, 'keydown', { key: 'ArrowDown' });
  assert.deepEqual([stops(), t.u.dom.document.activeElement], [[-1, 0], b], 'no wrap past the last row');
  await t.u.click(t.u.by('call-mute')); // a state change: the card re-reads and repaints the rows (a script click moves no focus here)
  const [a2, b2] = list.children;
  assert.notEqual(b2, b, 'the rows were repainted');
  assert.deepEqual([stops(), t.u.dom.document.activeElement], [[-1, 0], b2], 'the focused row keeps focus and the Tab stop across the repaint');
  t.u.dom.dispatch(b2, 'keydown', { key: 'ArrowUp' });
  assert.deepEqual([stops(), t.u.dom.document.activeElement], [[0, -1], a2]);
  t.u.dom.dispatch(a2, 'keydown', { key: 'ArrowDown' });
  const space = t.u.dom.dispatch(b2, 'keydown', { key: ' ' });
  await t.u.idle('picked');
  assert.equal(space.defaultPrevented, true, 'Space does not scroll the page');
  assert.deepEqual(t.u.calls.filter((c) => c.channel === 'call.switchCamera').map((c) => c.payload), [{ ref: refB }]);
});

test('MSGR-15.10 a microphone nobody chose says where to choose one; Accept stays so the user can try again', async () => {
  const t = await ui();
  t.f.state.next.push({ kind: 'off' });
  await t.u.select(t.u.row(rowRef, 'direct'));
  await t.u.click(t.u.by('call-video'));
  assert.equal(t.f.call.view().state, 'mic-off');
  assert.match(t.u.shows().state, /No microphone is chosen\. Choose one in Settings > Calls/);
  assert.equal(t.f.sent.length, 0, 'nothing was sent');
});

test('MSGR-15.10 the shipped theme: every video value is a named var in call.css, the actions row follows the video area, and the media host page loads only its two theme files', async () => {
  const css = await readFile(new URL('../src/renderer/call.css', import.meta.url), 'utf8');
  for (const name of ['--call-tile-radius: 22px', '--call-badge-height: 1.5rem', '--call-badge-radius: 0.5rem', '--call-self-width', '--call-self-inset', '--call-video-aspect']) assert.ok(css.includes(name), name);
  assert.match(css, /\.call-self \{[^}]*width: var\(--call-self-width\)[^}]*\}/);
  assert.doesNotMatch(css.slice(css.indexOf('MSGR-15.10-DESKTOP: video')).replace(/:root \{[^}]*\}/, ''), /#[0-9a-fA-F]{3,8}\b|rgba?\(/, 'no literal colour outside the :root vars');
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  assert.ok(html.indexOf('id="call-video-area"') < html.indexOf('class="call-actions"'), 'the controls come after the video area by DOM order');
  const host = await readFile(new URL('../src/renderer/call-media.html', import.meta.url), 'utf8');
  assert.match(host, /style-src 'self'/);
  assert.deepEqual([...host.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((m) => m[1]), ['./tokens.css', './call.css']);
  assert.match(host, /id="self-tile"[^>]*tabindex="0"[^>]*role="group"/);
});

test('MSGR-15.10 review: the camera row focus ring is the accent ring, and the "Camera off" badge text is fixed light on its fixed dark chip', async () => {
  const css = await readFile(new URL('../src/renderer/call.css', import.meta.url), 'utf8');
  const rule = (selector) => (css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`)) ?? [])[1] ?? '';
  const focus = rule('.call-camera-option:focus-visible');
  assert.match(focus, /outline: var\(--ws-focus-ring\) solid var\(--color-accent\)/, 'the workspace accent focus ring');
  assert.doesNotMatch(focus, /--color-line/, 'never the hairline border colour (about 1.3:1)');
  const badge = rule('.call-badge');
  assert.match(badge, /background: var\(--call-badge-bg\)/);
  assert.match(badge, /color: var\(--call-badge-fg\)/, 'a fixed text colour, not the theme-switching --color-text');
  assert.match(css, /--call-badge-fg: var\(--dark-color-text\);/, 'Call.dc.html:53 #EEF1EC, the dark palette text token in every theme');
});
