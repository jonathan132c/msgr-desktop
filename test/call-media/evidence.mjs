// TEST BUILD ONLY (MSGR-15.9-DESKTOP): the media-leg launcher's evidence rules (pure; test/call-media/launcher.mjs writes, and
// test/call-media-evidence.test.mjs re-derives, the retained report test/call-media/reports/<os>-<arch>.json). The required
// checks are the AC's, in its order; received audio is measured ONLY at the receiving host's synthetic analyser sink (never a
// hardware output: the report's `output` names it); a host whose audio capture is unavailable (headless, no capture device,
// the OS refused it) makes the evidence INCOMPLETE, never a failed criterion. MSGR_CALLS_BREAK names a broken candidate of these
// rules (fixtures/calls/broken-candidate.mjs) for the retained red runs.
export const ticket = 'MSGR-15.9-DESKTOP';
export const command = 'npm run call:media';
export const outputName = 'synthetic-analyser-sink';
export const requiredChecks = Object.freeze(['relay-to-relay pair', 'DTLS connected with an SRTP cipher', 'Opus packets with non-zero energy', 'tone heard', 'clean end']);
export const reportsDir = new URL('./reports/', import.meta.url);
export const reportName = (platform, arch) => `${platform}-${arch}.json`;
export const reportPath = (platform, arch) => `test/call-media/reports/${reportName(platform, arch)}`;
/** The launcher window (the workspace's default 1120 x 760, main.ts openWindow), where #call-place must be visible. */
export const windowSize = Object.freeze({ width: 1120, height: 760 });
export const toneHz = 440, toneToleranceHz = 30, energyFloor = 0.001;
/** Chromium's fake audio capture logs exactly this when the sandboxed audio service cannot read the tone file. */
export const fakeDeviceFailure = /Failed to read .* as input to the fake device/;

/** The file-backed tone was readable by the sandboxed audio service: no fake-device read failure on the child's stderr. */
export function toneReadable(stderr) { return typeof stderr === 'string' && !fakeDeviceFailure.test(stderr); }

/**
 * #call-place is VISIBLE by measurement, not presence: not hidden, rendered (display, visibility, opacity), a non-zero box
 * wholly inside the viewport, and the element itself is what a click at its centre hits.
 */
export function callPlaceVisible(m) {
  if (!m || m.present !== true) return false;
  const r = m.rect ?? {}, v = m.viewport ?? {};
  return m.hidden === false && m.display !== 'none' && m.visibility === 'visible' && Number(m.opacity) > 0 && r.width > 0 && r.height > 0
    && r.x >= 0 && r.y >= 0 && r.x + r.width <= v.width && r.y + r.height <= v.height && m.hit === true;
}

const near = (hz) => Math.abs(hz - toneHz) <= toneToleranceHz;
/** The five required checks, in order, from both hosts' payload-free stats and both machines' end reasons. */
export function checksFrom({ caller, callee, ended }) {
  const both = [caller, callee].filter(Boolean);
  const opus = (s) => /^audio\/opus$/i.test(s?.codec ?? '') && s.packets > 0 && s.energy > energyFloor;
  return [
    { name: requiredChecks[0], pass: both.length === 2 && both.every((s) => s.pair === 'relay-relay'), detail: both.map((s) => s.pair) },
    { name: requiredChecks[1], pass: both.length === 2 && both.every((s) => s.dtls === 'connected' && s.cipher !== 'none' && s.cipher !== ''), detail: both.map((s) => `${s.dtls}/${s.cipher}`) },
    { name: requiredChecks[2], pass: both.length === 2 && both.every(opus), detail: both.map((s) => `${s.codec} ${s.packets} ${s.energy}`) },
    { name: requiredChecks[3], pass: Boolean(callee) && callee.output === outputName && callee.energy > energyFloor && near(callee.peakHz), detail: callee ? `${callee.peakHz} Hz at ${callee.output}` : 'no stats' },
    { name: requiredChecks[4], pass: ended?.caller === 'hangup' && ended?.callee === 'peer-hangup', detail: `${ended?.caller ?? '-'} / ${ended?.callee ?? '-'}` },
  ];
}

/**
 * The run's status: `incomplete` whenever the host's audio capture was unavailable (named in `missing`), whatever else
 * happened; otherwise `passed` only when every required check passed, the tone was readable and #call-place was visible.
 */
export function verdict({ capture, checks, tone, callPlace }) {
  if (!capture || capture.available !== true) return { status: 'incomplete', missing: capture?.missing || 'host audio capture unavailable' };
  const pass = Array.isArray(checks) && checks.length === requiredChecks.length && checks.every((c, i) => c.name === requiredChecks[i] && c.pass === true) && tone === true && callPlace === true;
  return { status: pass ? 'passed' : 'failed', missing: '' };
}
