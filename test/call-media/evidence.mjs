// Media-evidence contract (MSGR-15.9-DESKTOP AC1), shared by the launcher (test/call-media/launcher.mjs, `npm run
// call:media`) and the gate (test/call-media-evidence.test.mjs) so neither restates the other. The launcher runs two
// controlled peers in the pinned Electron: each a production renderer window (index.html + call.js + the preload) over
// the production main-process call path (call.ts, call-native.ts, call-ports.ts, call-media.ts, call-boundary.ts,
// dispatchCapability, callMediaPermission), with REAL Chromium WebRTC between them through a local TURN relay
// (fixtures/call/turn-server.mjs) and sealed signaling over the fake msgr-server (fixtures/call/harness.mjs). It writes
// one retained report per OS/arch under test/call-media/reports/, stamped with mediaDigest() over every source that decides
// the media path; the gate recomputes it, so a committed report proves the CURRENT code. No Electron import here.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const ticket = 'MSGR-15.9-DESKTOP';
export const repoRoot = new URL('../../', import.meta.url);
export const reportsDir = new URL('reports/', import.meta.url);
/** Failing runs are retained here, never read by the gate: an attempt is evidence of the attempt, not proof. */
export const attemptsDir = new URL('attempts/', import.meta.url);
export const reportName = (platform, arch) => `${platform}-${arch}.json`;
/** The tone each peer's (fake, file-backed) capture device plays; each receiver must hear it in its <audio> sink. */
export const toneHz = 1000;
/** Minimum inbound Opus packets per receiver (20 ms frames: two seconds of voice). */
export const minPackets = 100;
/** The launcher's window size: wide enough (>= workspace.css's 900 px details-column breakpoint) that the details column,
 *  and in it the Call control (#call-place), is laid out beside the conversation instead of as a closed slide-over. */
export const windowSize = Object.freeze({ width: 1280, height: 800 });
/** Where received audio is measured (the report's `output`): a Web Audio analyser whose context has no output device;
 *  each window's own audio output is muted, so the proof never depends on, or plays through, a hardware output. */
export const analyserSink = 'synthetic AnalyserNode sink (AudioContext sinkId none; window audio muted, no hardware output)';

export const mediaSources = Object.freeze(['src/main/call.ts', 'src/main/call-codec.ts', 'src/main/call-native.ts', 'src/main/call-ports.ts',
  'src/main/call-media.ts', 'src/main/call-boundary.ts', 'src/main/delivery.ts', 'src/main/security.ts', 'src/main/profile-security.ts', 'src/main/call-security.ts','src/main/call-permission.ts', 'src/preload/preload.cjs',
  'src/renderer/index.html', 'src/renderer/call.js', 'test/fixtures/call/harness.mjs', 'test/fixtures/call/turn-server.mjs',
  'test/call-media/evidence.mjs', 'test/call-media/launcher.mjs']);

export async function mediaDigest(root = repoRoot) {
  const hash = createHash('sha256');
  for (const file of mediaSources) {
    const text = (await readFile(new URL(file, root), 'utf8')).replace(/\r\n/g, '\n');
    hash.update(`${file}\0${text.length}\0${text}\0`);
  }
  return hash.digest('hex');
}

/**
 * The directory the file-backed test tone is written to. Chromium's fake capture device reads the file in the AUDIO SERVICE
 * process, which is sandboxed: on macOS its seatbelt profile (common.sb + audio.sb) reads only system audio paths and the
 * outer app bundle (`(allow file-read* (subpath (param bundle-path)))`), not $TMPDIR, so a tone in os.tmpdir() fails with
 * "Failed to read ... as input to the fake device. Try disabling the sandbox". The tone therefore goes inside the running
 * Electron.app bundle on macOS (the sandbox stays on; the launcher removes the directory on exit). Elsewhere the scratch
 * directory is used. Pure (no Electron import) so test/call-media-evidence.test.mjs pins it.
 * @param {string} platform process.platform
 * @param {string} execPath the Electron main executable (process.execPath)
 * @param {string} scratch the launcher's scratch directory
 */
export function toneDirectory(platform, execPath, scratch) {
  if (platform !== 'darwin') return scratch;
  const parts = execPath.split('/');
  const app = parts.findLastIndex((p) => p.endsWith('.app'));
  if (app < 1) throw new Error('call media proof: the Electron executable is not inside an app bundle');
  return [...parts.slice(0, app + 1), 'Contents', 'Resources'].join('/');
}

/** Every check a media report must carry, in order; each must pass. */
export const requiredChecks = Object.freeze([
  'canary: two production renderer windows loaded the bundled entrypoint with the production preload',
  'the Call control (#call-place) is visible and hit-testable at the launcher window size',
  'capture: the sandboxed audio service read the file-backed test tone (the preflight stream carries it)',
  'both phones are offline: neither phone device ever connected',
  'caller places and callee answers through the production call UI, both reach in-call',
  'microphone: only audio-only media permission was requested, granted only while each call asked',
  'audio only: each peer sends and receives exactly one audio track and no video',
  'each media peer is built relay-only from exactly the TURN URIs the server returned',
  'only relay candidates were gathered, signaled and applied on both sides',
  'the selected ICE pair is relay to relay over UDP TURN on both sides',
  'media is encrypted: DTLS connected with an SRTP cipher on both sides',
  'the relay authenticated every allocation with the long-term credential after an unauthenticated challenge',
  'the relay carried DTLS and SRTP in both directions, and nothing it relayed was unclassified',
  'voice flows both ways: each receiver decodes Opus packets with non-zero audio energy',
  'tone heard: each receiver\'s <audio> sink is playing and the sender\'s tone is measured at the synthetic analyser sink',
  'signaling was sealed: every signal was a call envelope and the message relay saw no SDP, fingerprint, ICE password or TURN credential',
  'End call ends both sides cleanly: hangup for the caller, peer-hangup for the callee',
  'after the end: both peers closed, every microphone track stopped, both sinks cleared, the mic permission withdrawn',
  'after the end: both relay allocations were released',
]);

/** Retained reports name nothing host-specific: no absolute path, no IP address. */
export const hostSpecific = /\/Users\/|\/home\/|[A-Za-z]:[\\/]+Users[\\/]|\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/;
