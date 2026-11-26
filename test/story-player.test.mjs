// MSGR-23.13-DESKTOP (tests named MSGR-23.13): the isolated story player (story-player.ts), its production code over a fake
// offscreen window (fixtures/stories/photo.mjs playerEdge: the Electron edge only). The real offscreen, sandboxed renderer runs
// in the launch probe (test/probe/launcher.mjs: own pid, no bridge, a remote fetch refused, a real MP4 decoded to a frame).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as player from '../dist/main/story-player.js';
import { playerEdge } from './fixtures/stories/photo.mjs';

const { playerClip, playerMayRequest, playerOrigin, playerPage, playerResponse, playerWindowOptions, pauseScript, playScript, watchScript } = player;

test('MSGR-23.13: the player window is offscreen and OS-sandboxed, with no preload, no Node and its own in-memory partition', () => {
  const o = playerWindowOptions();
  assert.deepEqual([o.show, o.width, o.height, o.focusable], [false, 400, 700, false]);
  assert.deepEqual(o.webPreferences, { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false, webSecurity: true, partition: 'msgr-story-player', backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required',
    spellcheck: false, devTools: false, webviewTag: false, navigateOnDragDrop: false });
  assert.equal('preload' in o.webPreferences, false);
  assert.doesNotMatch(o.webPreferences.partition, /^persist:/, 'nothing of it is written to disk');
});

test('MSGR-23.13: the player session reaches only its page and its clip; the page runs no script and loads media only from that scheme', () => {
  assert.deepEqual([playerOrigin, playerClip], ['msgr-story-player://player/', 'msgr-story-player://player/clip']);
  for (const url of [playerOrigin, playerClip]) assert.equal(playerMayRequest(url), true, url);
  for (const url of ['https://example.com/', 'file:///etc/hosts', 'data:text/html,x', 'blob:file:///x', 'msgr-story-player://player/other', 'msgr-story-player://evil/clip'])
    assert.equal(playerMayRequest(url), false, url);
  const csp = playerPage.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.equal(csp, "default-src 'none'; media-src msgr-story-player:; style-src 'unsafe-inline'", 'no script-src: the page itself runs nothing');
  assert.match(playerPage, /<video src="msgr-story-player:\/\/player\/clip" preload="auto" playsinline /);
  assert.doesNotMatch(playerPage, /<script|\son[a-z]+=|https?:/);
  const clip = new Uint8Array([1, 2, 3]);
  assert.deepEqual(playerResponse(playerOrigin, null), { status: 200, type: 'text/html; charset=utf-8', body: playerPage });
  assert.deepEqual(playerResponse(playerClip, clip), { status: 200, type: 'video/mp4', body: clip });
  assert.deepEqual(playerResponse(playerClip, null), { status: 404, type: 'text/plain', body: '' }, 'no clip while nothing plays');
  assert.deepEqual(playerResponse('msgr-story-player://player/x', clip), { status: 404, type: 'text/plain', body: '' });
  // The scripts run in the page are fixed strings: nothing from the renderer or the file reaches them.
  for (const script of [watchScript, playScript, pauseScript]) assert.doesNotMatch(script, /\$\{|\+ /);
});

test('MSGR-23.13: play() copies the file, starts one fresh window per video and stops the previous; frames come out once each as RGBA', async () => {
  const p = playerEdge(), bytes = new Uint8Array([7, 7, 7, 7]);
  assert.equal(await p.player.play('a', bytes, false, false), 'ready');
  bytes.fill(0);
  assert.deepEqual([...p.player.clip()], [7, 7, 7, 7], 'its own copy');
  assert.deepEqual([p.windows[0].loads, p.windows[0].scripts, p.windows[0].fps], [[playerOrigin], [watchScript, playScript], 24]);
  assert.deepEqual(p.player.poll('a', false, false), { state: 'ready', frame: null }, 'nothing painted yet');
  p.windows[0].paint(1, 2, [1, 2, 3, 4, 5, 6, 7, 8]);
  const { frame } = p.player.poll('a', false, false);
  assert.deepEqual([frame.width, frame.height, [...frame.rgba]], [1, 2, [3, 2, 1, 4, 7, 6, 5, 8]], 'BGRA swapped to RGBA');
  assert.deepEqual(p.player.poll('a', false, false).frame, null, 'each frame once');
  p.windows[0].paint(2000, 1, new Uint8Array(8000));
  assert.deepEqual(p.player.poll('a', false, false).frame, null, 'a frame past the edge bound is never relayed');
  assert.deepEqual(p.player.poll('b', false, false), { state: 'none', frame: null }, 'another key is not playing');
  const clip = p.player.clip();
  assert.equal(await p.player.play('b', new Uint8Array([9]), true, true), 'ready');
  assert.deepEqual([p.windows[0].destroyed, [...clip]], [true, [0, 0, 0, 0]], 'the previous window destroyed and its clip zeroed');
  assert.deepEqual([p.windows[1].scripts, p.windows[1].muted, p.player.playing()], [[watchScript], [true], 'b'], 'paused: loaded, not played; muted from the start');
  p.player.poll('b', false, false);
  assert.deepEqual([p.windows[1].scripts.at(-1), p.windows[1].muted], [playScript, [true, false]]);
  p.player.stop();
  assert.deepEqual([p.windows[1].destroyed, p.player.clip(), p.player.playing()], [true, null, null]);
});

test('MSGR-23.13: the lease, a renderer that dies, a media error and a load that never finishes each stop the player', async () => {
  const p = playerEdge();
  await p.player.play('a', new Uint8Array([1]), false, false);
  p.player.poll('a', false, false);
  assert.equal(p.timers.filter((t) => t.ms === p.leaseMs && !t.cancelled).length, 1, 'each poll renews the one lease');
  p.fire(p.leaseMs);
  assert.deepEqual([p.windows[0].destroyed, p.player.playing()], [true, null]);
  await p.player.play('b', new Uint8Array([1]), false, false);
  p.windows[1].emit('render-process-gone', {}, { reason: 'crashed' });
  assert.deepEqual([p.player.poll('b', false, false), p.windows[1].destroyed, p.player.clip()], [{ state: 'failed', frame: null }, true, null]);
  await p.player.play('c', new Uint8Array([1]), false, false);
  p.windows[2].emit('page-title-updated', {}, 'error');
  assert.equal(p.player.poll('c', false, false).state, 'failed');
  const bad = playerEdge({ outcome: 'error' });
  assert.equal(await bad.player.play('d', new Uint8Array([1]), false, false), 'failed');
  assert.deepEqual([bad.windows[0].destroyed, bad.player.poll('d', false, false).state], [true, 'failed']);
  // A load that never settles: the load deadline fails it.
  const hung = playerEdge({ outcome: 'hang' });
  const playing = hung.player.play('e', new Uint8Array([1]), false, false);
  await new Promise((r) => setImmediate(r));
  assert.equal(hung.windows[0].scripts.at(-1), watchScript, 'waiting on the page');
  hung.fire(player.playerLoadMs);
  assert.equal(await playing, 'failed');
  assert.equal(hung.windows[0].destroyed, true);
});

test('MSGR-23.13: the player module stays electron-free and logs nothing', async () => {
  const source = await readFile(new URL('../src/main/story-player.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from 'electron'|console\.|\.log\(|diagnostic/);
});
