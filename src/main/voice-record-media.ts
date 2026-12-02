import type { Capture, CaptureEvents, Microphone } from './voice-record.js';
import { voiceMaxFrameBytes } from './voice-mux.js';

export const recordingProtocol = 'msgr-voice-record/1';
type CaptureChannel = { post(value: unknown): void; dispose(finished: boolean): void };
const exact = (value: Record<string, unknown>, fields: string[]) =>
  Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));

export function createCaptureProtocol(channel: CaptureChannel, events: CaptureEvents, deviceId: string | null) {
  let phase: 'loading' | 'authorizing' | 'requesting' | 'recording' | 'finishing' | 'dead' = 'loading';
  let completed: (() => void) | undefined, rejected: (() => void) | undefined;
  let timeout: NodeJS.Timeout | undefined;
  const dispose = (finished = false) => {
    if (phase === 'dead') return;
    phase = 'dead'; clearTimeout(timeout); rejected?.(); completed = rejected = undefined;
    channel.dispose(finished);
  };
  const failed: CaptureEvents['failed'] = (kind) => {
    if (phase === 'dead') return;
    dispose(); events.failed(kind);
  };
  const deadline = (ms: number) => {
    clearTimeout(timeout);
    timeout = setTimeout(() => failed('failed'), ms); timeout.unref();
  };
  const capture: Capture = {
    dispose,
    finish: () => new Promise<void>((resolve, reject) => {
      if (phase !== 'recording') { reject(new Error('recording refused')); return; }
      phase = 'finishing'; completed = resolve; rejected = () => reject(new Error('recording refused'));
      deadline(5000);
      try { channel.post({ protocol: recordingProtocol, kind: 'finish' }); } catch { failed('failed'); }
    }),
  };
  deadline(10_000);
  return {
    capture,
    failed,
    loaded: (authorize?: () => Promise<boolean>) => {
      if (phase !== 'loading') return;
      phase = 'authorizing';
      deadline(deviceId === null ? 5000 : 60_000);
      void (async () => {
        if (deviceId !== null && !(await authorize?.())) { failed('denied'); return; }
        if (phase !== 'authorizing') return;
        phase = 'requesting';
        channel.post({ protocol: recordingProtocol, kind: deviceId === null ? 'list' : 'start', deviceId });
      })().catch(() => failed('failed'));
    },
    receive: (data: unknown) => {
      if (typeof data !== 'object' || data === null) { failed('failed'); return; }
      const msg = data as Record<string, unknown>;
      const bytes = msg.bytes;
      const base = ['protocol', 'kind'];
      try {
        if (phase === 'dead') return;
        if (msg.protocol !== recordingProtocol) { failed('failed'); return; }
        if (phase === 'loading' || phase === 'authorizing') { failed('failed'); return; }
        if (msg.kind === 'failure' && exact(msg, [...base, 'state']) &&
            (msg.state === 'denied' || msg.state === 'device' || msg.state === 'unsupported' || msg.state === 'failed')) {
          failed(msg.state); return;
        }
        if (msg.kind === 'devices' && exact(msg, [...base, 'items']) && Array.isArray(msg.items) && msg.items.length <= 32) {
          const inputs: Microphone[] = [];
          for (const value of msg.items) {
            if (!value || typeof value !== 'object' || !exact(value, ['id', 'label']) ||
                typeof value.id !== 'string' || !/^[a-zA-Z0-9_-]{1,256}$/.test(value.id) ||
                typeof value.label !== 'string' || value.label.length > 96) { failed('failed'); return; }
            inputs.push({ id: value.id, label: value.label });
          }
          // Even an empty or redacted list replaces the current set of concrete inputs.
          events.devices(inputs);
          if (deviceId === null) { dispose(); events.ready(); }
          return;
        }
        if (msg.kind === 'ready' && exact(msg, base) && phase === 'requesting' && deviceId !== null) {
          phase = 'recording'; clearTimeout(timeout); events.ready(); return;
        }
        if (msg.kind === 'frame' && exact(msg, [...base, 'index', 'bytes']) && (phase === 'recording' || phase === 'finishing') &&
            typeof msg.index === 'number' && Number.isSafeInteger(msg.index) && msg.index >= 0 &&
            bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= voiceMaxFrameBytes) {
          events.frame(msg.index, bytes); return;
        }
        if (msg.kind === 'finished' && exact(msg, base) && phase === 'finishing') {
          const done = completed; rejected = undefined; dispose(true); done?.(); return;
        }
        failed('failed');
      } finally { if (bytes instanceof Uint8Array && bytes.length <= voiceMaxFrameBytes) bytes.fill(0); }
    },
  };
}
