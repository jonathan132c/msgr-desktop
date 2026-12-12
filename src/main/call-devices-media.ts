import type { CallSelection, Device } from './call-devices.js';

/**
 * The private call-device channel msgr-call-devices/1 (MSGR-15.14-DESKTOP), main side of call-devices-host.ts's hidden window, built
 * on the voice-record-media.ts pattern: bounded, strictly re-derived host messages. A malformed, unsolicited, oversized or late
 * message terminates the host (`failed`); nothing here carries media, a path, a key or a stream.
 *   main -> host: {kind: 'list', device} (a watcher: `devices` now and on every device change) or {kind: 'acquire', microphone,
 *     speaker, camera} (ids; null = off, '' = the default output).
 *   host -> main: {kind: 'devices', items [{id, label}] (<= 32)}, {kind: 'ready'} (every selected device acquired) or
 *     {kind: 'failure', state: denied | device | failed}.
 */
export const callProtocol = 'msgr-call-devices/1';
export type HostRequest = Readonly<{ kind: 'list'; device: 'audioinput' | 'audiooutput' | 'videoinput' }> | Readonly<{ kind: 'acquire'; selection: CallSelection }>;
export type HostEvents = { devices?(devices: readonly Device[]): void; ready?(): void; failed(state: 'denied' | 'device' | 'failed'): void };
type Channel = { post(value: unknown): void; dispose(): void };
const exact = (value: Record<string, unknown>, fields: string[]) =>
  Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
export const listDeadlineMs = 10_000, acquireDeadlineMs = 60_000;

export function createCallProtocol(channel: Channel, request: HostRequest, events: HostEvents, timer: typeof setTimeout = setTimeout) {
  let phase: 'loading' | 'authorizing' | 'requesting' | 'live' | 'dead' = 'loading';
  let timeout: NodeJS.Timeout | undefined;
  const dispose = () => {
    if (phase === 'dead') return;
    phase = 'dead'; clearTimeout(timeout);
    channel.dispose();
  };
  const failed: HostEvents['failed'] = (state) => {
    if (phase === 'dead') return;
    dispose(); events.failed(state);
  };
  const deadline = (ms: number) => { clearTimeout(timeout); timeout = timer(() => failed('failed'), ms); timeout.unref(); };
  deadline(listDeadlineMs);
  return {
    dispose,
    failed,
    loaded: (authorize?: () => Promise<boolean>) => {
      if (phase !== 'loading') return;
      phase = 'authorizing';
      deadline(request.kind === 'list' ? listDeadlineMs : acquireDeadlineMs);
      void (async () => {
        if (authorize && !(await authorize())) { failed('denied'); return; }
        if (phase !== 'authorizing') return;
        phase = 'requesting';
        channel.post(request.kind === 'list' ? { protocol: callProtocol, kind: 'list', device: request.device }
          : { protocol: callProtocol, kind: 'acquire', ...request.selection });
      })().catch(() => failed('failed'));
    },
    receive: (data: unknown) => {
      if (phase === 'dead') return;
      if (typeof data !== 'object' || data === null) { failed('failed'); return; }
      const msg = data as Record<string, unknown>, base = ['protocol', 'kind'];
      if (msg.protocol !== callProtocol || phase === 'loading' || phase === 'authorizing') { failed('failed'); return; }
      if (msg.kind === 'failure' && exact(msg, [...base, 'state']) && (msg.state === 'denied' || msg.state === 'device' || msg.state === 'failed')) {
        failed(msg.state); return;
      }
      if (msg.kind === 'devices' && request.kind === 'list' && exact(msg, [...base, 'items']) && Array.isArray(msg.items) && msg.items.length <= 32) {
        const inputs: Device[] = [];
        for (const value of msg.items) {
          if (!value || typeof value !== 'object' || !exact(value, ['id', 'label']) ||
              typeof value.id !== 'string' || !/^[a-zA-Z0-9_-]{1,256}$/.test(value.id) ||
              typeof value.label !== 'string' || value.label.length > 96) { failed('failed'); return; }
          inputs.push({ id: value.id, label: value.label });
        }
        phase = 'live'; clearTimeout(timeout);
        events.devices?.(inputs); return;
      }
      if (msg.kind === 'ready' && request.kind === 'acquire' && exact(msg, base) && phase === 'requesting') {
        phase = 'live'; clearTimeout(timeout); events.ready?.(); return;
      }
      failed('failed');
    },
  };
}
