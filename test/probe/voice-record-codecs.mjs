// MSGR-14.13-DESKTOP step 0: which AAC/M4A producer the pinned Electron offers, measured in a sandboxed hidden window.
// Synthesized silence/tone only; no microphone is opened (no permission is granted to this probe's session).
import { app, BrowserWindow, session } from 'electron';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { windowPreferences } from '../../dist/main/security.js';

app.enableSandbox();
app.on('window-all-closed', () => {});
const retained = new URL('../fixtures/voice-record/retained/', import.meta.url);
const report = { schema: 'msgr-voice-record-codecs/1', host: `${process.platform}-${process.arch}`, electron: process.versions.electron,
  chrome: process.versions.chrome, status: 'incomplete' };
let dir, win;
async function probe() {
  await app.whenReady();
  dir = await mkdtemp(join(tmpdir(), 'msgr-voice-codecs-'));
  const page = join(dir, 'probe.html');
  await writeFile(page, '<!doctype html><meta charset="utf-8"><title>codec probe</title>');
  const s = session.fromPartition('msgr-voice-codec-probe', { cache: false });
  s.setPermissionRequestHandler((_c, _p, callback) => callback(false));
  s.setPermissionCheckHandler(() => false);
  win = new BrowserWindow({ show: false, webPreferences: { ...windowPreferences(), session: s } });
  await win.loadURL(pathToFileURL(page).href);
  Object.assign(report, await win.webContents.executeJavaScript(`(async () => {
    const recorder = {};
    for (const type of ['audio/mp4', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4;codecs=opus', 'audio/webm;codecs=opus'])
      recorder[type] = typeof MediaRecorder === 'function' && MediaRecorder.isTypeSupported(type);
    const encoder = { available: typeof AudioEncoder === 'function' };
    if (encoder.available) {
      const config = { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 1, bitrate: 64000 };
      encoder.config = await AudioEncoder.isConfigSupported(config).then((r) => r.supported, () => false);
      if (encoder.config) {
        const chunks = []; let description = null;
        const e = new AudioEncoder({ output: (chunk, meta) => { chunks.push(chunk.byteLength); if (meta?.decoderConfig?.description) description = meta.decoderConfig.description.byteLength; }, error: () => {} });
        e.configure(config);
        const frames = 48000, pcm = new Float32Array(frames);
        for (let i = 0; i < frames; i++) pcm[i] = 0.2 * Math.sin(2 * Math.PI * 440 * i / 48000);
        e.encode(new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: frames, numberOfChannels: 1, timestamp: 0, data: pcm }));
        await e.flush(); e.close();
        encoder.encodedChunks = chunks.length; encoder.descriptionBytes = description; encoder.maxChunkBytes = Math.max(0, ...chunks);
      }
    }
    return { mediaRecorder: recorder, audioEncoder: encoder, getUserMedia: typeof navigator.mediaDevices?.getUserMedia === 'function',
      audioWorklet: typeof AudioWorkletNode === 'function', trackProcessor: typeof MediaStreamTrackProcessor === 'function' };
  })()`));
  // AAC-LC through WebCodecs, muxed by the main process into an unfragmented M4A (the phone's stts/stsz layout), is the
  // producer only when the encoder really emitted frames and an AudioSpecificConfig here.
  // MediaRecorder's audio/mp4 is fragmented (moof), which the shared playback reader (voice-media.js) and the phone's
  // stts/stsz reading refuse, so it is never the producer even where isTypeSupported says yes.
  report.choice = report.trackProcessor && report.audioEncoder.config && report.audioEncoder.encodedChunks > 0 && report.audioEncoder.descriptionBytes > 0
    ? 'webcodecs-aac-main-mux' : 'unsupported-on-this-host';
  report.status = 'observed';
}
void probe().catch(() => { report.status = 'incomplete'; process.exitCode = 1; }).finally(async () => {
  if (win && !win.isDestroyed()) win.destroy();
  if (dir) await rm(dir, { recursive: true, force: true });
  await mkdir(retained, { recursive: true });
  await writeFile(new URL(`codecs-${process.platform}-${process.arch}.json`, retained), JSON.stringify(report, null, 2) + '\n');
  app.exit(process.exitCode ?? 0);
});
