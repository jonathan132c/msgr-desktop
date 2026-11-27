import type { CapabilityHandlersFor } from './security.js';
import type { ChatBlock } from './chat-block.js';
import type { Chats } from './chats.js';
import { maxRecordMs, recordStates, type DeviceView, type RecordView, type VoiceRecorder } from './voice-record.js';
import { maxListedDevices } from './voice-record-media.js';

/**
 * MSGR-14.13-DESKTOP: the recorder's public surface. Opaque refs, state words and bounded numbers only: no microphone
 * device id, audio byte, path, key or URL crosses either way. security.ts spreads these specs into its ONE registry and
 * calls the two validators below from validateCapabilityRequest / dispatchCapability (kept here: security.ts is at its size
 * budget). voice.recordList lists the microphones in context (a trusted chooser opening), voice.recordDevice reads one row
 * of that list, voice.recordChoose sets the NEXT recording's microphone ('' = system default).
 */
type Spec = Readonly<Record<string, 'string' | 'number' | 'boolean'>>;
const view = Object.freeze({ schemaVersion: 'number', state: 'string', elapsed: 'number', devices: 'number', device: 'number', limit: 'boolean', revision: 'number' }) as Spec;
const none = Object.freeze({}) as Spec;
export const recordCapabilities = Object.freeze({
  'voice.recordStatus': Object.freeze({ request: Object.freeze({ revision: 'number' }) as Spec, response: view }),
  'voice.recordList': Object.freeze({ request: none, response: view }),
  'voice.recordDevice': Object.freeze({ request: Object.freeze({ index: 'number' }) as Spec,
    response: Object.freeze({ schemaVersion: 'number', found: 'boolean', ref: 'string', label: 'string', selected: 'boolean' }) as Spec }),
  'voice.recordChoose': Object.freeze({ request: Object.freeze({ ref: 'string' }) as Spec, response: view }),
  'voice.recordStart': Object.freeze({ request: Object.freeze({ chatRef: 'string' }) as Spec, response: view }),
  'voice.recordStop': Object.freeze({ request: none, response: view }),
  'voice.recordCancel': Object.freeze({ request: none, response: view }),
  'voice.recordSend': Object.freeze({ request: none, response: view }),
});
export type RecordChannel = keyof typeof recordCapabilities;
export interface RecordContract {
  'voice.recordStatus': { request: { revision: number }; response: RecordView };
  'voice.recordList': { request: Record<string, never>; response: RecordView };
  'voice.recordDevice': { request: { index: number }; response: DeviceView };
  'voice.recordChoose': { request: { ref: string }; response: RecordView };
  'voice.recordStart': { request: { chatRef: string }; response: RecordView };
  'voice.recordStop': { request: Record<string, never>; response: RecordView };
  'voice.recordCancel': { request: Record<string, never>; response: RecordView };
  'voice.recordSend': { request: Record<string, never>; response: RecordView };
}
const ref = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const int = (v: unknown, min: number, max: number) => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
export const isRecordChannel = (channel: string): channel is RecordChannel => Object.hasOwn(recordCapabilities, channel);
/** Values the exact-shape check cannot see; false refuses the whole request before any handler runs. */
export function recordRequestValid(channel: RecordChannel, p: Record<string, unknown>): boolean {
  if (channel === 'voice.recordStatus') return int(p.revision, -1, Number.MAX_SAFE_INTEGER);
  if (channel === 'voice.recordDevice') return int(p.index, 0, maxListedDevices - 1);
  if (channel === 'voice.recordChoose') return p.ref === '' || ref(p.ref);
  if (channel === 'voice.recordStart') return ref(p.chatRef);
  return true;
}
/** Bounded answers only, even if a handler returned a mistyped result. */
export function recordResponseValid(channel: RecordChannel, r: Record<string, unknown>): boolean {
  if (r.schemaVersion !== 1) return false;
  if (channel === 'voice.recordDevice') {
    return r.found === true ? ref(r.ref) && typeof r.label === 'string' && r.label.length <= 256 && !/[\p{Cc}\p{Cf}]/u.test(r.label)
      : r.ref === '' && r.label === '' && r.selected === false;
  }
  return recordStates.includes(r.state as never) && int(r.elapsed, 0, maxRecordMs) && int(r.devices, 0, maxListedDevices)
    && int(r.device, -1, (r.devices as number) - 1) && int(r.revision, 0, Number.MAX_SAFE_INTEGER);
}

/** The production chat port: a listed, unblocked direct chat (the converged block policy, unknown = refused) records. */
export function recordChat(chats: Pick<Chats, 'rows'>, block: Pick<ChatBlock, 'status'>, chatRef: string): 'direct' | 'other' | null {
  const row = chats.rows().find((r) => r.ref === chatRef);
  if (!row) return null;
  if (row.kind !== 'direct') return 'other';
  const status = block.status(chatRef);
  return status.known && !status.blocked ? 'direct' : 'other';
}

export function voiceRecordBoundary(recorder: () => VoiceRecorder): CapabilityHandlersFor<RecordChannel> {
  return Object.freeze({
    'voice.recordStatus': ({ revision }: { revision: number }) => recorder().status(revision),
    'voice.recordList': () => recorder().list(),
    'voice.recordDevice': ({ index }: { index: number }) => recorder().device(index),
    'voice.recordChoose': ({ ref: deviceRef }: { ref: string }) => recorder().choose(deviceRef),
    'voice.recordStart': ({ chatRef }: { chatRef: string }) => recorder().start(chatRef),
    'voice.recordStop': () => recorder().stop(),
    'voice.recordCancel': () => recorder().cancel(),
    'voice.recordSend': () => recorder().send(),
  });
}
