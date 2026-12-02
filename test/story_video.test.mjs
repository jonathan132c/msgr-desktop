import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createStoryVideo, storyVideoProtocol } from '../dist/main/story-video.js';
import { within } from './fixtures/settings/settings-ui.mjs';
import { launchDigest } from './probe/evidence.mjs';

function host() {
  const commands = [], timers = [], stop = [];
  let onMessage, now = 0;
  const video = createStoryVideo({
    post: (value) => commands.push(structuredClone(value)),
    onMessage: (fn) => { onMessage = fn; },
    onFailure: () => {},
    stop: () => stop.push('muted', 'destroyed', 'port closed'),
  }, Buffer.from('private fixture bytes'), (fn, ms) => {
    const timer = { fn, at: now + ms, cancelled: false };
    timers.push(timer);
    return () => { timer.cancelled = true; };
  });
  return { video, commands, stop, reply: (overrides = {}) => {
    const value = { v: storyVideoProtocol, id: commands.at(-1).id, width: 2, height: 1, rgba: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]),
      duration: 7000, position: 100, ...overrides };
    onMessage(value); return value.rgba;
  }, advance: (ms) => {
    now += ms;
    for (const timer of timers) if (!timer.cancelled && timer.at <= now) { timer.cancelled = true; timer.fn(); }
  } };
}

test('the private host acknowledges frames and controls and expires after 750 ms without a poll', async () => {
  const h = host();
  const first = h.video.frame({ muted: true, paused: false });
  assert.equal(Buffer.from(h.commands[0].bytes).toString(), 'private fixture bytes');
  assert.equal(await h.video.frame({ muted: true, paused: true }), null, 'there is one frame request in flight');
  h.reply();
  assert.deepEqual(await within(first, 'initial host frame'), { width: 2, height: 1, rgba: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]), duration: 7000, position: 100 });
  h.advance(749);
  assert.deepEqual(h.stop, []);
  const pause = h.video.frame({ muted: false, paused: true });
  assert.deepEqual(h.commands[1], { v: storyVideoProtocol, id: 2, muted: false, paused: true });
  h.advance(700);
  h.reply();
  assert.equal((await within(pause, 'pause frame')).position, 100);
  h.advance(49);
  assert.deepEqual(h.stop, []);
  h.advance(1);
  assert.deepEqual(h.stop, ['muted', 'destroyed', 'port closed']);
});

test('oversize frames fail closed and explicit stop suppresses and erases a late frame', async () => {
  const tooBig = host(), pending = tooBig.video.frame({ muted: false, paused: false });
  const malformed = tooBig.reply({ width: 701 });
  assert.equal(await within(pending, 'oversize frame refused'), null);
  assert.ok(malformed.every((b) => b === 0));
  const closed = host(), reading = closed.video.frame({ muted: false, paused: false });
  closed.video.stop();
  assert.equal(await within(reading, 'stopped frame resolves'), null);
  assert.ok(closed.reply().every((b) => b === 0));
  closed.video.stop(); closed.advance(750);
  assert.deepEqual(closed.stop, ['muted', 'destroyed', 'port closed']);
});

test('polls preserve a warming host and a missing reply has an independent bound', async () => {
  const h = host(), pending = h.video.frame({ muted: true, paused: true });
  for (let i = 0; i < 19; i++) {
    h.advance(500);
    assert.equal(h.video.keepAlive(), true);
  }
  h.advance(500);
  assert.equal(await within(pending, 'unanswered frame reaches its deadline'), null);
  assert.equal(h.video.keepAlive(), false);
  assert.deepEqual(h.stop, ['muted', 'destroyed', 'port closed']);
});

test('retained macOS evidence measures the current isolated Chromium video and audio state', async () => {
  const report = JSON.parse(await readFile(new URL('./fixtures/stories/retained/video-darwin-arm64.json', import.meta.url), 'utf8'));
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(report.sourceDigest, await launchDigest());
  assert.deepEqual([report.platform, report.arch, report.electron], ['darwin', 'arm64', pkg.devDependencies.electron]);
  assert.match(report.fixtureDigest, /^[0-9a-f]{64}$/);
  assert.deepEqual(report.dimensions, [96, 64]);
  assert.equal(report.audioDecoded, true);
  assert.equal(report.declaredDuration, 5000);
  assert.ok(Number.isFinite(report.decodedDuration) && report.decodedDuration > 0);
  assert.deepEqual(report.controls, { first: [true, false], paused: [false, true], resumed: [false, false] });
  assert.deepEqual(report.hostile, { node: 'undefined,undefined,undefined', opened: false, remote: false, file: false, permission: 'denied' });
  assert.equal(report.destroyed, true);
});
