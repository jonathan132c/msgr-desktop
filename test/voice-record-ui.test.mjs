// MSGR-14.13-DESKTOP: the production renderer script voice-record-ui.js over the production dispatcher and recorder
// (fixtures/voice-record/record-ui.mjs + harness.mjs): trusted activation only, the chosen microphone, the in-context
// denial, Stop and send / Cancel and what is said. Geometry (44 px targets, the recording state's layout change) is
// MEASURED in Electron by test/probe/voice-record.mjs, not in this DOM model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { alice } from './fixtures/messages/harness.mjs';
import { recordFixture } from './fixtures/voice-record/harness.mjs';
import { loadRecordUi } from './fixtures/voice-record/record-ui.mjs';

async function opened(r) {
  const ui = await loadRecordUi(r);
  await ui.rendered(1); ui.row('Alice Liddell').click(); await ui.loaded(1);
  await ui.until(() => ui.record.disabled === false, 'recording offered in a direct chat');
  return ui;
}

test('only a TRUSTED record click starts; recording shows elapsed m:ss, moves focus to Stop and send, and Stop sends the note', async () => {
  const r = await recordFixture(); let ui;
  try {
    ui = await opened(r);
    ui.record.dispatch('click', { isTrusted: false });
    await ui.idle();
    assert.deepEqual([r.access.asked, r.capture.hosts.length], [0, 0], 'a script-made click has no authority');
    ui.record.focus(); ui.record.dispatch('click', { isTrusted: true });
    await ui.until(() => ui.state() === 'recording', 'recording shown');
    assert.equal(ui.chip.hidden, false); assert.equal(ui.time(), '0:00'); assert.equal(ui.text(), 'Recording');
    assert.equal(ui.focused(), ui.stop, 'focus moves to Stop and send');
    assert.equal(ui.record.disabled, false, 'never disabled under focus'); assert.equal(ui.record.getAttribute('aria-disabled'), 'true');
    assert.ok(ui.said().includes('Recording started'));
    r.capture.last().emit(30);
    ui.stop.dispatch('click', { isTrusted: true });
    await ui.until(() => ui.by('composer').dataset.recording === 'sent', 'sent');
    await r.a.settled('note sent');
    assert.equal(ui.chip.hidden, true); assert.ok(ui.said().includes('Voice message sent'));
    assert.equal((await r.a.peerReceives(r.a.f.device(alice, 1))).length, 1);
  } finally { ui?.root.dispatch('pagehide'); await r.cleanup(); }
});

test('focus never rests on a hidden chip control: Stop and send hands it to the record button while sending, and it stays there', async () => {
  const r = await recordFixture({ holdSend: true }); let ui;
  try {
    ui = await opened(r);
    ui.record.focus(); ui.record.dispatch('click', { isTrusted: true });
    await ui.until(() => ui.state() === 'recording', 'recording shown');
    assert.equal(ui.focused(), ui.stop);
    r.capture.last().emit(10);
    ui.stop.dispatch('click', { isTrusted: true });
    await r.sendGate.reached(1);
    await ui.until(() => ui.state() === 'sending', 'sending shown');
    assert.equal(ui.stop.hidden, true); assert.equal(ui.cancel.hidden, true);
    assert.equal(ui.focused(), ui.record, 'the hidden Stop and send handed focus to the record button');
    r.sendGate.release();
    await ui.until(() => ui.by('composer').dataset.recording === 'sent', 'sent');
    assert.equal(ui.focused(), ui.record);
  } finally { ui?.root.dispatch('pagehide'); await r.cleanup(); }
});

test('the microphone menu lists in context and a trusted choice is the microphone the next note opens', async () => {
  const r = await recordFixture(); let ui;
  try {
    ui = await opened(r);
    ui.mic.dispatch('click', { isTrusted: true });
    await ui.until(() => ui.calls.filter((c) => c.channel === 'voice.recordDevice').length === 2, 'both microphones read');
    await ui.idle();
    assert.equal(ui.menu.hidden, false, 'the menu is open once the list is answered');
    assert.deepEqual(ui.calls.map((c) => c.channel).filter((c) => c.startsWith('voice.recordL')), ['voice.recordList'], 'listed in the context of the trusted click');
    const items = ui.menu.children;
    assert.deepEqual(items.map((b) => [b.textContent, b.getAttribute('role'), b.getAttribute('aria-checked')]),
      [['System default', 'menuitemradio', 'true'], ['Built-in Microphone', 'menuitemradio', 'false'], ['USB Microphone', 'menuitemradio', 'false']]);
    assert.equal(ui.focused(), items[0], 'the current choice has focus');
    assert.equal(ui.mic.getAttribute('aria-expanded'), 'true');
    assert.ok(!JSON.stringify(ui.calls).includes('mic-usb'), 'no device id ever reaches the renderer');
    items[2].dispatch('click', { isTrusted: true });
    await ui.until(() => ui.said().includes('Microphone: USB Microphone'), 'choice said');
    assert.equal(ui.menu.hidden, true); assert.equal(ui.focused(), ui.mic);
    ui.record.dispatch('click', { isTrusted: true });
    await ui.until(() => ui.state() === 'recording', 'recording shown');
    assert.equal(r.capture.last().startedWith, 'mic-usb');
    assert.equal(ui.text(), 'Recording · USB Microphone');
    ui.cancel.dispatch('click', { isTrusted: true });
    await ui.until(() => ui.said().includes('Recording cancelled'), 'cancel said');
    assert.equal(ui.chip.hidden, true); assert.equal(r.staged.length, 0);
  } finally { ui?.root.dispatch('pagehide'); await r.cleanup(); }
});

test('a denied microphone leaves recording off and says so; Dismiss clears it; a group chat offers no recording', async () => {
  const r = await recordFixture({ access: false }); let ui;
  try {
    ui = await opened(r);
    ui.record.dispatch('click', { isTrusted: true });
    await ui.until(() => ui.state() === 'denied', 'denial shown');
    assert.match(ui.text(), /Microphone access is off/); assert.ok(ui.said().some((s) => /Microphone access is off/.test(s)));
    assert.equal(ui.stop.hidden, true); assert.equal(ui.cancel.textContent, 'Dismiss');
    assert.equal(r.capture.hosts.length, 0);
    ui.cancel.dispatch('click', { isTrusted: true });
    await ui.until(() => ui.state() === 'idle', 'dismissed');
    assert.equal(ui.chip.hidden, true);
    ui.row('Book club').click(); await ui.loaded(2);
    await ui.until(() => ui.record.disabled === true, 'no recording in a group');
    assert.equal(ui.mic.disabled, true);
  } finally { ui?.root.dispatch('pagehide'); await r.cleanup(); }
});

test('the shipped markup and theme: 44 px-class controls from the composer vocabulary, every value a token or --ws- name', async () => {
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  assert.match(html, /<button id="composer-mic" class="button-icon composer-mic" type="button" aria-label="Choose microphone" aria-haspopup="menu" aria-controls="record-menu" aria-expanded="false" disabled>/);
  assert.match(html, /<button id="composer-record" class="button-icon composer-record" type="button" aria-label="Record voice message" disabled>/);
  assert.match(html, /<p id="record-live" class="record-live" role="status" aria-live="polite" aria-atomic="true"><\/p>/);
  assert.match(html, /<div id="record-menu" class="folder-menu record-menu" role="menu" aria-label="Microphone" hidden><\/div>/);
  const rules = css.slice(css.indexOf('/* MSGR-14.13-DESKTOP'), css.indexOf('.record-live {') + 200);
  assert.doesNotMatch(rules, /#[0-9a-f]{3,8}\b|\d+px/i, 'no raw colour or pixel value: tokens.css / --ws- names only');
  assert.match(rules, /\.composer-recording-cancel \{[^}]*height: var\(--size-control\)/);
  // Below 900 px the chooser is not shown, so the field is not squeezed (MEASURED by test/probe/voice-record.mjs at 480 / 800 px).
  const narrow = css.slice(css.indexOf('@media (max-width: 899.98px)'));
  assert.match(narrow.slice(0, narrow.indexOf('\n}')), /\.composer \.composer-mic \{ display: none; \}/);
});
