import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { storedAttachmentId } from '../dist/main/attachments.js';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';
import { heldBoundary } from './fixtures/attachments/harness.mjs';
import { deferred, receivedVoiceFixture } from './fixtures/voice-notes/harness.mjs';
import { within } from './fixtures/unlink/harness.mjs';

test('production conversation scripts/dispatcher: visible-control model, trusted Enter/Space and speed selection reach playback', async () => {
  const f = await receivedVoiceFixture(); let ui;
  try {
    const { row } = await f.receive();
    ui = await loadSearchUi({ call: f.call }, { voice: true, composer: true });
    await ui.rendered(1); ui.row('Alice Liddell').click(); await ui.loaded(1);
    const voiceBox = () => {
      const bubble = Array.from(ui.by('transcript').children).find((n) => n.dataset.messageRef === row.messageRef);
      const box = bubble?.children[0]?.children[2];
      return box?.children.find((n) => n.className === 'msg-voice');
    };
    await ui.until(() => voiceBox() !== undefined, 'production voice controls mounted');
    const [play, speed, time, note] = voiceBox().children;
    assert.equal(play.getAttribute('aria-label'), 'Play voice note'); assert.equal(speed.getAttribute('aria-label'), 'Voice note playback speed');
    assert.deepEqual(speed.children.map((n) => n.value), ['1', '1.5', '2']);
    play.dispatch('click', { isTrusted: false });
    assert.equal(f.sink.hosts.length, 0, 'synthetic activation has no authority');
    // Regression (Electron probe): `disabled` on the focused button while loading drops focus to <body>, so the next Space
    // pauses nothing. Record every write: the loading state must be announced by aria-disabled only.
    let disabled = play.disabled, disabledWrites = 0; const busy = [];
    Object.defineProperty(play, 'disabled', { configurable: true, get: () => disabled, set: (v) => { if (v) disabledWrites++; disabled = v; } });
    const setAttribute = play.setAttribute.bind(play);
    play.setAttribute = (name, value) => { if (name === 'aria-disabled') busy.push(value); setAttribute(name, value); };
    play.focus(); play.dispatch('keydown', { key: 'Enter', isTrusted: true });
    await ui.until(() => ui.by('transcript').dataset.voiceState === 'playing', 'voice output acknowledged in UI');
    assert.equal(play.getAttribute('aria-label'), 'Pause voice note'); assert.equal(note.textContent, 'Playing');
    assert.equal(disabledWrites, 0, 'the focused play button is never disabled while the note loads');
    assert.ok(busy.includes('true') && play.getAttribute('aria-disabled') === 'false', `loading announced, then cleared: ${busy}`);
    f.clock.advance(1000); speed.value = '2'; speed.dispatch('change', { isTrusted: true });
    await ui.until(() => f.sink.events.includes('rate:2') && speed.value === '2', 'speed applied to output');
    play.dispatch('keydown', { key: ' ', isTrusted: true });
    await ui.until(() => ui.by('transcript').dataset.voiceState === 'paused', 'Space pauses output');
    assert.equal(note.textContent, 'Paused'); assert.match(time.textContent, /0:01/);
    // Native geometry and real Tab order are measured by the Electron producer, not this DOM model.
  } finally { ui?.root.dispatch('pagehide'); await f.cleanup(); }
});

test('voice controls keep keyboard focus and one toggle model: speed never disabled, held Enter swallowed, label-only state', async () => {
  const f = await receivedVoiceFixture(); let ui;
  try {
    const { row } = await f.receive();
    ui = await loadSearchUi({ call: f.call }, { voice: true, composer: true });
    await ui.rendered(1); ui.row('Alice Liddell').click(); await ui.loaded(1);
    const voiceBox = () => Array.from(ui.by('transcript').children).find((n) => n.dataset.messageRef === row.messageRef)
      ?.children[0]?.children[2]?.children.find((n) => n.className === 'msg-voice');
    await ui.until(() => voiceBox() !== undefined, 'production voice controls mounted');
    const [play, speed] = voiceBox().children;
    // `disabled` on a focused select drops keyboard focus to <body> the moment a note ends, fails or is protected.
    let disabled = speed.disabled, disabledWrites = 0;
    Object.defineProperty(speed, 'disabled', { configurable: true, get: () => disabled, set: (v) => { if (v) disabledWrites++; disabled = v; } });
    await ui.until(() => speed.getAttribute('aria-disabled') === 'true', 'an idle note announces its speed control unavailable');
    speed.value = '2'; speed.dispatch('change', { isTrusted: true });
    assert.equal(speed.value, '1', 'a change while unavailable is reverted'); assert.ok(!f.sink.events.includes('rate:2'));
    play.focus(); play.dispatch('keydown', { key: 'Enter', isTrusted: true });
    await ui.until(() => ui.by('transcript').dataset.voiceState === 'playing', 'voice output acknowledged in UI');
    assert.equal(speed.getAttribute('aria-disabled'), 'false');
    // A held Enter's auto-repeat must be default-prevented too, or the browser clicks the button on every repeat.
    const held = play.dispatch('keydown', { key: 'Enter', isTrusted: true, repeat: true });
    assert.equal(held.defaultPrevented, true, 'a repeated Enter cannot become a click');
    assert.equal(ui.by('transcript').dataset.voiceState, 'playing', 'the repeat itself toggles nothing');
    // The label says what pressing does; aria-pressed on top of a changing label is ambiguous (WAI-ARIA APG).
    assert.equal(play.getAttribute('aria-label'), 'Pause voice note'); assert.equal(play.getAttribute('aria-pressed'), null);
    assert.equal(disabledWrites, 0, 'the speed select is never disabled');
    const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
    assert.match(css, /\.msg-voice \.msg-file-action\[aria-disabled="true"\] \{[^}]*cursor: default/, 'a busy play button looks unavailable');
    assert.match(css, /\.msg-voice-speed\[aria-disabled="true"\] \{[^}]*cursor: default/, 'an unavailable speed control looks unavailable');
  } finally { ui?.root.dispatch('pagehide'); await f.cleanup(); }
});

test('cached corruption shows a usable Try again in the production conversation and recovers through that control', async () => {
  const f = await receivedVoiceFixture(); let ui;
  try {
    const { doc, row } = await f.receive();
    ui = await loadSearchUi({ call: f.call }, { voice: true, composer: true });
    await ui.rendered(1); ui.row('Alice Liddell').click(); await ui.loaded(1);
    const box = () => Array.from(ui.by('transcript').children).find((n) => n.dataset.messageRef === row.messageRef)?.children[0]?.children[2];
    const controls = () => box()?.children.find((n) => n.className === 'msg-voice');
    await ui.until(() => controls() !== undefined, 'ready voice controls mounted');
    assert.equal(box().children[4].hidden, true, 'a ready note has no retry action');
    const id = storedAttachmentId(doc.attachments[0].attachmentId), sealed = await f.a.h.store().getAttachment(id);
    sealed[0] ^= 1; await f.a.h.store().putAttachment(id, sealed);
    const requests = f.a.store.calls.length;
    controls().children[0].dispatch('keydown', { key: 'Enter', isTrusted: true });
    await ui.until(() => ui.by('transcript').dataset.voiceState === 'decrypt', 'cached corruption answered in UI');
    assert.match(controls().children[3].textContent, /Use Try again/);
    assert.equal(f.sink.hosts.length, 0); assert.equal(f.a.store.calls.length, requests);
    const refresh = async (name) => {
      const before = Number(ui.by('transcript').dataset.refreshed ?? 0);
      // Advance only an armed production transcript poll and await its own completion/rearm signal.
      for (let attempt = 0; attempt < 5 && Number(ui.by('transcript').dataset.refreshed ?? 0) === before; attempt++) {
        await ui.until(() => ui.timers.length > 0, `${name}: poll armed`); ui.tick();
        await ui.until(() => ui.timers.length > 0 || Number(ui.by('transcript').dataset.refreshed ?? 0) > before, `${name}: poll answered`);
      }
      await ui.until(() => Number(ui.by('transcript').dataset.refreshed ?? 0) > before, name);
    };
    await refresh('corrupt attachment revision repainted');
    const retry = box().children[4];
    assert.deepEqual([box().dataset.state, retry.hidden, retry.disabled], ['decrypt', false, false]);
    retry.click();
    await ui.until(() => ui.by('transcript').dataset.retriesFiles === '1', 'explicit retry answered');
    assert.equal(f.a.store.calls.filter((c) => c.method === 'GET').length, 2, 'the visible action re-fetches ciphertext');
    await refresh('replacement ciphertext ready in transcript');
    assert.deepEqual([box().dataset.state, box().children[4].hidden], ['ready', true]);
    controls().children[0].dispatch('keydown', { key: 'Enter', isTrusted: true });
    await ui.until(() => ui.by('transcript').dataset.voiceState === 'playing', 'recovered voice output acknowledged');
    assert.equal(controls().children[3].textContent, 'Playing'); assert.equal(f.sink.hosts.length, 1);
  } finally { ui?.root.dispatch('pagehide'); await f.cleanup(); }
});

for (const navigation of ['chat-switch', 'row-removal']) test(`production ${navigation} cancels pending playback before play/status replies reach the controls`, async () => {
  const f = await receivedVoiceFixture(), read = heldBoundary('pending voice ciphertext read');
  const statusHeld = deferred(), releaseStatus = deferred(), stopped = deferred(), played = deferred();
  let ui, holdStatus = false;
  try {
    const { row, chatRef } = await f.receive();
    // Delay only an IPC reply and the existing managed-store read edge. Receive, attachment opening, dispatcher,
    // playback cancellation and the shipped conversation scripts are the production implementations.
    ui = await loadSearchUi({ call: async (channel, payload) => {
      const value = await f.call(channel, payload);
      if (channel === 'voice.status' && holdStatus && value.state === 'loading') {
        statusHeld.resolve(); await releaseStatus.promise;
      }
      if (channel === 'voice.stop') stopped.resolve(value);
      if (channel === 'voice.play') played.resolve(value);
      return value;
    } }, { voice: true, composer: true });
    await ui.rendered(1); ui.row('Alice Liddell').click(); await ui.loaded(1);
    const bubble = () => Array.from(ui.by('transcript').children).find((n) => n.dataset.messageRef === row.messageRef);
    const controls = () => bubble()?.children[0]?.children[2]?.children.find((n) => n.className === 'msg-voice');
    await ui.until(() => controls() !== undefined && ui.by('transcript').dataset.voiceState === 'idle', 'initial voice controls acknowledged');
    f.a.reads.beforeRead = (id) => read.enter(id); holdStatus = true;
    controls().children[0].dispatch('keydown', { key: 'Enter', isTrusted: true });
    await read.reached(); await within(statusHeld.promise, 'loading status reply held outside renderer');
    assert.equal((await f.voice.status(-1)).state, 'loading');
    assert.equal(ui.by('transcript').dataset.voiceState, 'idle', 'the renderer has not learned the pending message ref');
    if (navigation === 'chat-switch') {
      const next = Array.from(ui.rows.children).find((n) => n.dataset.ref !== chatRef);
      assert.ok(next, 'a different production chat row is available'); next.click(); await ui.loaded(2);
    } else bubble().remove();
    const reset = await within(stopped.promise, `${navigation} stop acknowledged while playback read is held`);
    assert.deepEqual([reset.state, reset.messageRef], ['idle', '']);
    assert.equal(f.sink.hosts.length, 0, 'navigation invalidates playback before any decode/output');
    read.release(); releaseStatus.resolve();
    await within(played.promise, 'cancelled play reply completed');
    await within(f.voice.settled(), 'cancelled playback resources settled');
    assert.equal((await f.voice.status(-1)).messageRef, '');
    assert.equal(f.sink.hosts.length, 0, 'releasing late store/IPC replies cannot start a note outside its view');
  } finally {
    read.release(); releaseStatus.resolve(); ui?.root.dispatch('pagehide'); await f.cleanup();
  }
});

test('MSGR-11.186 N2 the voice.status loop issues no call while document.hidden and resumes with one once visible', async () => {
  const f = await receivedVoiceFixture(); let ui;
  // Count every voice.status the shipped voice.js issues through a fake call() over the production dispatcher.
  let started = 0, settled = 0, stops = 0; const pending = new Set();
  try {
    await f.receive();
    ui = await loadSearchUi({ call: (channel, payload) => {
      if (channel === 'voice.stop') stops++;
      if (channel !== 'voice.status') return f.call(channel, payload);
      started++;
      const p = f.call(channel, payload).finally(() => { settled++; pending.delete(p); });
      pending.add(p); return p;
    } }, { voice: true, composer: true });
    await ui.rendered(1); ui.row('Alice Liddell').click(); await ui.loaded(1);
    // The loop is parked on main's bounded wait (the 1000 ms timer of the fixture's voice clock, never advanced here).
    await ui.until(() => ui.by('transcript').dataset.voiceState === 'idle' && pending.size === 1 && settled >= 1, 'voice.status long-poll parked');
    const parked = [...pending][0], before = started;
    ui.setHidden(true);
    assert.equal(stops, 1, 'becoming hidden still stops playback explicitly');
    // That stop moves main's revision, which answers the one in-flight wait at once (not the timer).
    await within(parked, 'the in-flight voice.status answered after the hide');
    const drained = () => new Promise(setImmediate);
    await drained();
    for (let i = 0; i < 3; i++) { f.clock.advance(1000); await drained(); }
    assert.equal(started, before, `no new voice.status while hidden (${started - before} issued)`);
    assert.equal(pending.size, 0, 'nothing left waiting while hidden');
    ui.setHidden(false);
    await ui.until(() => started > before, 'visible again: the loop resumes with a voice.status call');
  } finally { ui?.root.dispatch('pagehide'); f.clock.advance(1000); await f.cleanup(); }
});

test('the Electron voice probe geometry expression evaluates after two layout frames', async () => {
  const source = await readFile(new URL('probe/voice.mjs', import.meta.url), 'utf8');
  const expression = source.match(/const measured = await run\(`([^`]+)`\);/)?.[1];
  assert.ok(expression, 'exercise the exact string evaluated by the UI evidence producer');
  const frames = [], labels = ['Pause voice note', 'Voice note playback speed'];
  const nodes = labels.map((label) => ({ getBoundingClientRect: () => ({ width: 80, height: 48 }), getAttribute: () => label }));
  const measured = runInNewContext(expression, {
    requestAnimationFrame: (fn) => frames.push(fn),
    document: { documentElement: {}, querySelectorAll: () => nodes },
    getComputedStyle: () => ({ display: 'inline-block', visibility: 'visible', getPropertyValue: () => '48px' }),
  });
  assert.equal(frames.length, 1); frames.shift()();
  assert.equal(frames.length, 1); frames.shift()();
  const result = await within(measured, 'voice probe geometry resolved');
  assert.deepEqual(JSON.parse(JSON.stringify(result)), labels.map((label) => ({ width: 80, height: 48, display: 'inline-block', visibility: 'visible', label, control: 48 })));
});
