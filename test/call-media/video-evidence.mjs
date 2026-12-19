// TEST BUILD ONLY (MSGR-15.10-DESKTOP): the video launcher's evidence rules (pure; test/call-media/video-launcher.mjs writes, and
// test/call-video-evidence.test.mjs re-derives, the retained report test/call-media/reports/msgr-15-10-<os>-<arch>.json). The
// required checks are the ACs' in order. Everything is measured at the production hosts: the receiving page's decoded frame
// counters, the capture tracks' own readyState and deviceId, the self view's rectangle before and after real pointer input, and
// the host process's destruction. A host with no fake / real camera capture (headless, the OS refused it) is INCOMPLETE evidence,
// never a failed criterion; real cameras, the OS camera prompt, an OS screen lock, Windows and Linux stay attended (docs/manual-tests.md).
import { selfViewOk } from '../layout/call-video.mjs';

export const ticket = 'MSGR-15.10-DESKTOP';
export const command = 'npm run call:video';
export const requiredChecks = Object.freeze([
  'relay-to-relay pair, DTLS connected with an SRTP cipher, Opus packets at both hosts',
  'remote video frames decoded at both hosts',
  'camera on: the self view renders and drags to every corner and past the edges inside the video area',
  'switching camera: the new device sends and only the old capture track ended',
  'a denied camera leaves voice going',
  'lock: the camera track ended, no frame reaches the peer, audio goes on',
  'unlink: with the microphone and camera live, the host is gone and nothing is sent',
]);
export const reportsDir = new URL('./reports/', import.meta.url);
export const reportName = (platform, arch) => `msgr-15-10-${platform}-${arch}.json`;
export const reportPath = (platform, arch) => `test/call-media/reports/${reportName(platform, arch)}`;
export const windowSize = Object.freeze({ width: 1120, height: 760 });

const grew = (pair) => Boolean(pair) && pair.after > pair.before;
const still = (pair) => Boolean(pair) && pair.after === pair.before;
const live = (t) => t.readyState === 'live';

/** The seven required checks, in order, from the launcher's payload-free measurements. */
export function checksFrom(m) {
  const both = [m?.caller, m?.callee].filter(Boolean);
  const frames = m?.frames;
  const sw = m?.switch, lock = m?.locked, un = m?.unlinked, den = m?.denied;
  const result = [
    { name: requiredChecks[0], pass: both.length === 2 && both.every((s) => s.pair === 'relay-relay' && s.dtls === 'connected' && s.cipher !== 'none' && s.cipher !== ''
      && /^audio\/opus$/i.test(s.codec ?? '') && s.packets > 0), detail: both.map((s) => `${s.pair} ${s.dtls}/${s.cipher} ${s.codec} ${s.packets}`) },
    { name: requiredChecks[1], pass: Boolean(frames?.a && frames?.b) && [frames.a, frames.b].every((f) => f.width > 0 && f.height > 0 && grew(f.frames)),
      detail: frames ? [frames.a, frames.b].map((f) => `${f?.width}x${f?.height} ${f?.frames?.before}->${f?.frames?.after}`) : [] },
    { name: requiredChecks[2], pass: Boolean(m?.self) && m.self.live === true && selfViewOk(m.self.drag), detail: m?.self ? `live ${m.self.live}, ${m.self.drag?.stops?.length ?? 0} stops` : 'no measurement' },
    { name: requiredChecks[3], pass: Boolean(sw) && sw.state === 'on' && Boolean(sw.before.deviceId) && Boolean(sw.after.deviceId) && sw.before.deviceId !== sw.after.deviceId
      && sw.after.deviceId === sw.expected && sw.tracks.filter((t) => t.kind === 'video').filter(live).length === 1 && sw.tracks.filter((t) => t.kind === 'video' && t.deviceId === sw.before.deviceId).every((t) => !live(t))
      && sw.tracks.filter((t) => t.kind === 'audio').every(live) && grew(sw.peerFrames) && sw.refChanged === true,
      detail: sw ? `${sw.state} ${sw.tracks.map((t) => `${t.kind}:${t.readyState}`).join(',')}` : 'no measurement' },
    { name: requiredChecks[4], pass: Boolean(den) && den.camera === 'denied' && den.call === 'in-call' && den.videoTracks === 0 && grew(den.audioPackets), detail: den ? `${den.camera} ${den.call}` : 'no measurement' },
    { name: requiredChecks[5], pass: Boolean(lock) && lock.camera === 'protected' && lock.call === 'in-call' && lock.videoTracks.every((t) => !live(t)) && lock.videoTracks.length > 0
      && lock.audioTracks.every(live) && still(lock.peerFrames) && grew(lock.audioPackets) && lock.sinks === 0, detail: lock ? `${lock.camera} ${lock.call} sinks ${lock.sinks}` : 'no measurement' },
    { name: requiredChecks[6], pass: Boolean(un) && un.liveBefore >= 2 && un.destroyed === true && un.state === 'ended' && un.reason === 'unlinked' && un.sent === 0,
      detail: un ? `${un.liveBefore} live tracks, host gone ${un.destroyed} (same turn ${un.goneInSameTurn}, ${un.goneAfterMs} ms)` : 'no measurement' },
  ];
  return result;
}

/** `incomplete` whenever camera capture was unavailable (named in `missing`); otherwise `passed` only when every required check passed. */
export function verdict({ capture, checks }) {
  if (!capture || capture.available !== true) return { status: 'incomplete', missing: capture?.missing || 'host camera capture unavailable' };
  const pass = Array.isArray(checks) && checks.length === requiredChecks.length && checks.every((c, i) => c.name === requiredChecks[i] && c.pass === true);
  return { status: pass ? 'passed' : 'failed', missing: '' };
}
