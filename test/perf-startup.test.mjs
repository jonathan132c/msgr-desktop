// Gate side of the MSGR-16.16-DESKTOP startup benchmark (AC1): `npm run check` cannot boot Electron and never re-times anything; it verifies the RETAINED
// artifact `npm run bench:startup` (test/perf/startup-launcher.mjs) wrote: the reproducible fixture, the device and build, every launch's raw marks, and the
// proposed 1.5 s target RE-DERIVED here from them (a miss is a recorded fact, not a failure; an unmeasured or missing value is). "Chat list visible" is
// judged on the recorded MEASURED rect, never on an element existing. The artifact counts only if its source digest matches the code being gated. The launch
// classification (timeout vs stopped vs harness-failed) and the launcher's observation are proven with controlled stub children, signal-driven, never a sleep.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { digestDir, reportFailed } from './evidence-dir.mjs';
import { observeLaunch } from './perf/startup-launcher.mjs';
import { bounds, chatListVisible, classifyLaunch, dataset, launches, namedGaps, percentile, reportName, retainedDir as retainedBase, round, schema, startupDigest, startupTarget, target,
  ticket } from './fixtures/perf/startup-evidence.mjs';

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const digest = await startupDigest(), dir = digestDir(retainedBase, digest);
const names = (await readdir(dir).catch(() => [])).filter((n) => /^startup-.*\.json$/.test(n)).sort();
const reports = await Promise.all(names.map(async (name) => ({ name, text: await readFile(new URL(name, dir), 'utf8') })));
const ms = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

test('at least one retained startup artifact exists for the current sources', () => {
  assert.ok(reports.length > 0, 'no artifact under test/fixtures/perf/retained/ for the current sources: re-run `npm run bench:startup` on a host with a window server after changing them');
});

for (const { name, text } of reports) {
  const report = JSON.parse(text);
  test(`${name}: a ${ticket} benchmark of the reproducible ${dataset.chats}-chat fixture on this device and build`, () => {
    assert.equal(report.schema, schema); assert.equal(report.ticket, ticket); assert.equal(name, reportName(report.platform, report.arch));
    assert.deepEqual(Object.fromEntries(Object.keys(dataset).map((k) => [k, report.dataset[k]])), dataset);
    assert.equal(report.dataset.listed, dataset.chats); assert.match(report.dataset.titlesDigest, /^[0-9a-f]{64}$/);
    assert.deepEqual(report.launches, launches);
    const d = report.device, b = report.build;
    assert.equal(d.platform, report.platform); assert.equal(d.arch, report.arch);
    assert.ok(typeof d.osVersion === 'string' && d.osVersion !== '' && typeof d.osRelease === 'string' && typeof d.cpuModel === 'string' && d.cpus > 0 && d.memoryGiB > 0, 'device OS, CPU, cores, memory');
    assert.ok(d.displayHz > 0 && d.scaleFactor > 0, 'the display the frames were timed on');
    assert.equal(b.electron, pkg.devDependencies.electron); assert.match(b.chrome, /^\d+\./); assert.match(b.commit, /^([0-9a-f]{40}|unknown)$/);
    assert.ok(b.window.width > 0 && b.window.height > 0);
  });
  test(`${name}: the artifact proves the current startup path and bench sources (re-run \`npm run bench:startup\` after changing them)`, () => {
    assert.equal(report.build.sourceDigest, digest);
  });
  test(`${name}: every launch is a fresh process with raw marks, and "visible" is a MEASURED rect, never element presence`, () => {
    assert.equal(report.runs.length, launches.first + launches.warm);
    assert.deepEqual(report.runs.map((r) => r.kind), ['first', ...Array(launches.warm).fill('warm')]);
    assert.deepEqual(report.runs.map((r) => r.index), report.runs.map((_, i) => i));
    for (const r of report.runs) {
      assert.ok(['measured', 'timeout'].includes(r.outcome), `a recorded launch is measured or timed out, never stopped or failed: ${r.outcome}`);
      if (r.outcome !== 'measured') { assert.equal(r.spawnToVisibleMs, null); continue; }
      const m = r.marks;
      assert.ok(ms(r.spawnToVisibleMs) && [m.appReadyMs, m.windowCreatedMs, m.boundMs, m.didFinishLoadMs, m.firstContentfulPaintMs, m.rowsListedMs, m.visibleMs].every(ms), JSON.stringify(r));
      assert.ok(m.appReadyMs <= m.windowCreatedMs + 1 && m.windowCreatedMs <= m.boundMs && m.windowCreatedMs < m.didFinishLoadMs && m.rowsListedMs <= m.visibleMs + 2, JSON.stringify(m)); // +2: the page and main read two process clocks
      assert.ok(m.firstContentfulPaintMs < m.visibleMs, 'the first paint precedes the listed chat list');
      assert.ok(r.spawnToVisibleMs >= m.visibleMs - 5, 'the parent\'s spawn-to-visible time contains the child\'s own boot');
      assert.equal(r.rows, dataset.chats);
      assert.deepEqual(chatListVisible(r.rect, r.computed, r.rows, { expectedRows: dataset.chats, viewport: r.viewport }), { visible: true, reason: 'visible' });
      assert.deepEqual(r.visible, { visible: true, reason: 'visible' });
      assert.equal(r.computed.onboardingHidden, true); assert.ok(r.rect.height > 0 && r.rect.top >= 0 && r.rect.top + r.rect.height <= r.viewport.height);
    }
  });
  test(`${name}: the proposed ${target.threshold} ms target is re-derived from the per-launch results (p95 of the warm launches; the first reported apart)`, () => {
    const warm = report.runs.filter((r) => r.kind === 'warm' && r.outcome === 'measured').map((r) => r.spawnToVisibleMs);
    assert.deepEqual(report.target, startupTarget(report.runs));
    assert.equal(report.target.proposedMs, target.threshold); assert.equal(report.target.proposedMs, 1500);
    if (report.target.complete) {
      assert.equal(warm.length, launches.warm); assert.equal(report.target.measuredMs, round(percentile(warm, 95)));
      assert.equal(report.target.met, report.target.measuredMs <= 1500); assert.equal(report.target.firstMs, report.runs[0].spawnToVisibleMs);
    } else assert.deepEqual([report.target.measuredMs, report.target.met], [null, false], 'an incomplete run measured nothing and passed nothing');
    assert.deepEqual(report.summary.warmMs, [...warm].sort((a, b) => a - b));
  });
  test(`${name}: the artifact names its gaps, is not a failed-run report, and carries no host-absolute path`, () => {
    assert.deepEqual(report.namedGaps, namedGaps); assert.ok(namedGaps.some((g) => /composeLink/.test(g)) && namedGaps.some((g) => /reboot/.test(g)) && namedGaps.some((g) => /keychain/.test(g)));
    assert.equal(reportFailed(new URL(name, dir)), false, 'a top-level result / status / code would make the heal re-run the producer forever');
    for (const key of ['result', 'status', 'code']) assert.equal(key in report, false, key);
    assert.doesNotMatch(text, /\/Users\/|\/home\/|[A-Za-z]:[\\/]+Users[\\/]|msgr-startup-bench-|msgr-probe-profile/);
  });
}

test('classifyLaunch keeps timeout, stopped, harness-failed and measured distinct (judged from what the parent observed)', () => {
  assert.equal(classifyLaunch({ timedOut: true, signal: 'SIGKILL', code: null }), 'timeout');
  assert.equal(classifyLaunch({ timedOut: true, signal: 'SIGTERM', code: null }), 'timeout', 'the bound expiring wins even when the kill was a SIGTERM');
  for (const [signal, code] of [['SIGTERM', null], ['SIGINT', null], [null, 143], [null, 130]]) assert.equal(classifyLaunch({ signal, code }), 'stopped', `${signal} ${code}`);
  assert.equal(classifyLaunch({ code: 0 }), 'measured');
  assert.equal(classifyLaunch({ code: 0, visible: false }), 'harness-failed', 'a clean exit that never printed the visible line measured nothing');
  for (const args of [{ code: 1 }, { code: 2, signal: null }, { signal: 'SIGSEGV', code: null }, { signal: 'SIGKILL', code: null }, {}]) assert.equal(classifyLaunch({ ...args, visible: true }) === 'measured', args.code === 0, JSON.stringify(args));
  assert.deepEqual([...new Set(['timeout', 'stopped', 'harness-failed', 'measured'])].length, 4);
});

test('"visible" is judged on the measured layout: an empty, offscreen or covered list is not visible however many rows exist', () => {
  const viewport = { width: 1120, height: 728 }, rect = { left: 8, top: 60, width: 320, height: 56 }, shown = { display: 'flex', visibility: 'visible', onboardingHidden: true };
  const judge = (over = {}) => chatListVisible('rect' in over ? over.rect : rect, over.computed ?? shown, over.rows ?? 40, { expectedRows: 40, viewport });
  assert.deepEqual(judge(), { visible: true, reason: 'visible' });
  assert.equal(judge({ rect: { ...rect, height: 0 } }).reason, 'empty-rect'); assert.equal(judge({ rect: { ...rect, width: 0 } }).reason, 'empty-rect');
  assert.equal(judge({ rect: { ...rect, top: 900 } }).reason, 'outside-viewport'); assert.equal(judge({ rect: { ...rect, left: -400 } }).reason, 'outside-viewport');
  assert.equal(judge({ rect: null }).reason, 'no-measured-rect'); assert.equal(judge({ rect: { left: 'x' } }).reason, 'no-measured-rect');
  assert.equal(judge({ rows: 39 }).reason, 'rows-not-listed'); assert.equal(judge({ rows: 0 }).reason, 'rows-not-listed');
  assert.equal(judge({ computed: { ...shown, onboardingHidden: false } }).reason, 'not-shown', 'the onboarding route still covers the window');
  assert.equal(judge({ computed: { ...shown, display: 'none' } }).reason, 'not-shown'); assert.equal(judge({ computed: { ...shown, visibility: 'hidden' } }).reason, 'not-shown');
  assert.equal(chatListVisible(rect, shown, 5, { expectedRows: 0, viewport }).visible, false, 'no expected rows is no proof');
});

/** A stub child the launcher observes: stdout data, one exit, a recorded kill; nothing sleeps, every step is the test's own signal. */
function stubChild() {
  const child = new EventEmitter(); child.stdout = new EventEmitter(); child.kills = [];
  child.kill = (signal) => { child.kills.push(signal); queueMicrotask(() => child.emit('exit', null, signal)); };
  return child;
}
function fakeTimers() {
  const armed = []; let clock = 0;
  return { armed, now: () => clock, advance: (ms) => { clock += ms; }, setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; armed.push(t); return t; }, clearTimer: (t) => { t.cleared = true; } };
}

test('observeLaunch: a launch that prints the visible line and exits 0 is measured from spawn (the parent\'s own clock)', async () => {
  const timers = fakeTimers(), child = stubChild(), run = observeLaunch({ spawnChild: () => child, ...timers });
  timers.advance(1234.5); child.stdout.emit('data', Buffer.from('boot noise\nCHAT-LIST-VISIBLE\n')); timers.advance(50); child.emit('exit', 0, null);
  assert.deepEqual(await run.done, { outcome: 'measured', spawnToVisibleMs: 1234.5, code: 0, signal: null });
  assert.equal(timers.armed.length, 1); assert.equal(timers.armed[0].ms, bounds.launchMs); assert.equal(timers.armed[0].cleared, true, 'the bound is cancelled once the child exits');
});

test('observeLaunch: a hung child is killed when the launcher\'s own bound expires and is a `timeout` that records no time and no pass', async () => {
  const timers = fakeTimers(), child = stubChild(), run = observeLaunch({ spawnChild: () => child, ...timers });
  assert.equal(child.kills.length, 0, 'nothing is killed before the bound');
  timers.armed[0].fn();
  const result = await run.done;
  assert.deepEqual(child.kills, ['SIGKILL']); assert.deepEqual(result, { outcome: 'timeout', spawnToVisibleMs: null, code: null, signal: 'SIGKILL' });
});

test('observeLaunch: a forwarded SIGTERM is `stopped` (never `timeout`, never measured), even after the visible line was printed', async () => {
  const timers = fakeTimers(), child = stubChild(), run = observeLaunch({ spawnChild: () => child, ...timers });
  child.stdout.emit('data', 'CHAT-LIST-VISIBLE\n');
  run.stop();
  const result = await run.done;
  assert.deepEqual(child.kills, ['SIGTERM']); assert.deepEqual(result, { outcome: 'stopped', spawnToVisibleMs: null, code: null, signal: 'SIGTERM' });
  const timeout = observeLaunch({ spawnChild: stubChild, ...fakeTimers() }); timeout.stop();
  assert.notEqual((await timeout.done).outcome, 'timeout');
});

test('observeLaunch: a child that exits 0 without the visible line, a crash, and a spawn error are `harness-failed`', async () => {
  for (const act of [(c) => c.emit('exit', 0, null), (c) => c.emit('exit', 1, null), (c) => c.emit('exit', null, 'SIGSEGV'), (c) => c.emit('error', new Error('spawn ENOENT'))]) {
    const child = stubChild(), run = observeLaunch({ spawnChild: () => child, ...fakeTimers() });
    act(child);
    const result = await run.done; assert.equal(result.outcome, 'harness-failed'); assert.equal(result.spawnToVisibleMs, null);
  }
});
