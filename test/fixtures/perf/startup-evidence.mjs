// Startup benchmark evidence contract (MSGR-16.16-DESKTOP AC1), shared by the producer (test/perf/startup-launcher.mjs, `npm run
// bench:startup`) and the gate (test/perf-startup.test.mjs), the same split as fixtures/transcript/bench-evidence.mjs: `npm run check`
// cannot boot Electron and never re-times anything; it verifies the RETAINED per-OS artifact, stamped with a digest over every source that
// decides what was measured. The <= 1.5 s figure is the spec's PROPOSAL, read from dist/main/performance-policy.js (never copied here):
// the artifact records the raw per-run marks and whether the proposal was met; a miss is a recorded fact, not a gate failure.
// No Electron import here: the gate runs under plain node.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { needPolicy, targetOf } from './policy.mjs';

export const ticket = 'MSGR-16.16-DESKTOP', schema = 'msgr-startup-bench/1';
export const repoRoot = new URL('../../../', import.meta.url);
export const retainedDir = new URL('retained/', import.meta.url);
export const retained = retainedDir;
export const reportName = (platform, arch) => `startup-${platform}-${arch}.json`;
export const target = targetOf('startup');
/** The reproducible fixture: one linked, synced store of `chats` direct chats from a fixed PRNG seed, and the window the production entrypoint opens in. */
export const dataset = Object.freeze({ seed: 0x1610, chats: 40 });
/** One first-of-session launch is reported apart; the target is judged on the p95 of `warm` further launches, each a fresh process and profile. */
export const launches = Object.freeze({ first: 1, warm: 20 });
/** Every wait is bounded and named: the whole launch (the parent's bound decides a hung launch: `timeout`), and the child's own backstop on its renderer signal,
 * deliberately longer so the parent's observation, never the child's say-so, is what records a timeout. */
export const bounds = Object.freeze({ launchMs: 45_000, rendererMs: 90_000 });
export const metric = 'process spawn (the launcher\'s performance.now()) to the CHAT-LIST-VISIBLE line: the chat rows listed, then the first frame after them with a measured rect (height > 0, inside the viewport) and the onboarding route hidden';
/** Gaps the artifact states about itself (what this measurement does not cover). */
export const namedGaps = Object.freeze([
  'main.ts composeLink with a configured server is not on the timed path: no dist/server-config.json and no phone-linked identity exist locally, so the production composition is rebound over the seeded store at browser-window-created',
  'cold start after a reboot is not measured: only the first launch of this session and warm launches',
  'the OS keychain unwrap is excluded: the seeded store is wrapped by a fixed bench key (seed.mjs perfSecretStore), as the 13.3 / 13.10 benches use a fake secret store',
  'the spec\'s "mid-range laptop" has no defined reference machine: this host is recorded, never claimed as one',
  'the renderer-to-main reply hop (executeJavaScript) plus the stdout pipe is inside spawnToVisibleMs, always against the proposal: any renderer signal costs that hop, and subtracting it would mix the renderer clock into a figure observed from outside the process; each run\'s marks.frameMs records the in-child part (marks.visibleMs - marks.frameMs)',
]);

export const startupSources = Object.freeze(['src/main/performance-policy.ts', 'src/main/main.ts', 'src/main/security.ts', 'src/main/chats.ts', 'src/main/chats-boundary.ts', 'src/main/sync.ts',
  'src/main/sync-boundary.ts', 'src/main/onboarding.ts', 'src/main/onboarding-boundary.ts', 'src/main/device-store.ts', 'src/preload/preload.cjs', 'src/renderer/index.html', 'src/renderer/ui.js',
  'src/renderer/chats.js', 'src/renderer/onboarding.js', 'src/renderer/workspace.css', 'test/perf/startup-launcher.mjs', 'test/perf/startup.mjs', 'test/fixtures/perf/startup-evidence.mjs',
  'test/fixtures/perf/seed.mjs', 'test/fixtures/perf/secret-store.mjs', 'test/fixtures/perf/policy.mjs']);

export async function startupDigest(root = repoRoot) {
  const hash = createHash('sha256');
  for (const file of startupSources) {
    const text = (await readFile(new URL(file, root), 'utf8')).replace(/\r\n/g, '\n');
    hash.update(`${file}\0${text.length}\0${text}\0`);
  }
  return hash.digest('hex');
}
/** Nearest-rank percentile of a list of milliseconds. */
export const percentile = (values, p) => { const s = [...values].sort((a, b) => a - b); return s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)] ?? 0; };
export const round = (ms) => Math.round(ms * 100) / 100;

/**
 * How one launch ended, from what the PARENT observed of the child process alone (it is never the child's own say-so):
 * `timeout` (the launcher's own bound expired and it killed the child), `stopped` (a forwarded SIGTERM / SIGINT, exit 143 / 130: nothing is recorded),
 * `measured` (a clean exit that printed the visible line), else `harness-failed`. A timeout is never reported as stopped, nor either as measured.
 */
export function classifyLaunch({ timedOut = false, signal = null, code = null, visible = true } = {}) {
  if (timedOut) return 'timeout';
  if (signal === 'SIGTERM' || signal === 'SIGINT' || code === 143 || code === 130) return 'stopped';
  return code === 0 && signal === null && visible === true ? 'measured' : 'harness-failed';
}

/**
 * Is the chat list VISIBLE, judged on MEASURED layout and never on element presence? `rect` is the first listed row's getBoundingClientRect(),
 * `computed` what getComputedStyle said about the list and the onboarding route, `rows` how many rows are listed.
 */
export function chatListVisible(rect, computed, rows, { expectedRows, viewport }) {
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!rect || !['left', 'top', 'width', 'height'].every((k) => num(rect[k]))) return { visible: false, reason: 'no-measured-rect' };
  if (!(rows >= expectedRows && expectedRows > 0)) return { visible: false, reason: 'rows-not-listed' };
  if (!(rect.width > 0 && rect.height > 0)) return { visible: false, reason: 'empty-rect' };
  if (rect.left < 0 || rect.top < 0 || rect.left + rect.width > viewport.width || rect.top + rect.height > viewport.height) return { visible: false, reason: 'outside-viewport' };
  if (!computed || computed.display === 'none' || computed.visibility === 'hidden' || computed.onboardingHidden !== true) return { visible: false, reason: 'not-shown' };
  return { visible: true, reason: 'visible' };
}

/** Warm launches only (kind `warm`, outcome `measured`). */
const warmMs = (runs) => runs.filter((r) => r.kind === 'warm' && r.outcome === 'measured').map((r) => r.spawnToVisibleMs);
/** The startup target, derived from the per-run results alone (the gate re-derives it field by field). Incomplete when any launch was not measured. */
export function startupTarget(runs) {
  const { meets } = needPolicy(), warm = warmMs(runs), first = runs.find((r) => r.kind === 'first'), complete = warm.length === launches.warm && first?.outcome === 'measured' && runs.length === launches.first + launches.warm;
  const measuredMs = complete ? round(percentile(warm, 95)) : null;
  return { proposedMs: target.threshold, metric, measuredMs, firstMs: first?.outcome === 'measured' ? first.spawnToVisibleMs : null, warmMeasured: warm.length, complete,
    met: complete && meets(target, measuredMs) };
}
