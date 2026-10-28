import { fromBase64, isAci, maxDeviceNameLength, profileKeyLength, registrationIdRange } from './link-codec.js';
import type { LinkNative } from './link-native.js';

/**
 * The linked-device context (MSGR-12.6-DESKTOP; contract name msgr-linked-device-context-v1): the main-process-only
 * API through which later composition roots (prekey generation/publication, MSGR-12.5-DESKTOP; delivery,
 * MSGR-12.12-DESKTOP) read this device's linked identity and authentication material. It reads one record from the
 * MSGR-12.4-DESKTOP encrypted device store (namespace `protocol`, id `linked-device`) that provisioning.ts writes in a
 * single atomic put only after PUT /v1/devices/link returned a validated {aci, deviceId}. Secret values are reachable
 * only through accessor calls that return fresh copies; no renderer capability serves this module, and nothing logs.
 * Every read re-validates the record, including the identity key pair through the native adapter, so a tampered or
 * unreadable record is `unreadable`, never a partial context.
 */
export const linkedDeviceNamespace = 'protocol';
export const linkedDeviceRecordId = 'linked-device';
export const linkedDeviceFormat = 'msgr-linked-device/1';
/** The record's exact serialized fields, in order. */
export const linkedDeviceRecordFields = Object.freeze(['format', 'aci', 'deviceId', 'registrationId', 'identityKeyPair',
  'profileKey', 'deviceName', 'devicePassword'] as const);
/** The context's readiness states. */
export const linkedDeviceStates = Object.freeze(['unlinked', 'unreadable', 'ready-for-initial-sync'] as const);
/** The ready context's members, in order (the msgr-linked-device-context-v1 fields). */
export const linkedDeviceContextFields = Object.freeze(['state', 'aci', 'deviceId', 'registrationId', 'identityKeyPair',
  'profileKey', 'deviceAuth'] as const);

export interface LinkedDeviceRecord {
  format: typeof linkedDeviceFormat; aci: string; deviceId: number; registrationId: number; identityKeyPair: string;
  profileKey: string | null; deviceName: string; devicePassword: string;
}
export interface LinkedDeviceStore { get(namespace: 'protocol', id: string): unknown; put(namespace: 'protocol', id: string, value: unknown): Promise<void> }
export type LinkedDeviceContext = Readonly<{ state: 'unlinked' } | { state: 'unreadable' } | {
  state: 'ready-for-initial-sync';
  aci: string; deviceId: number; registrationId: number;
  /** libsignal IdentityKeyPair.serialize() bytes (a copy). */
  identityKeyPair(): Buffer;
  /** The 33-byte serialized identity public key (a copy). */
  identityPublicKey(): Buffer;
  /** The account's 32-byte profile key when the phone shared one, else null. */
  profileKey(): Buffer | null;
  /** Device authentication for the server: Basic <aci>.<deviceId>:<password>. */
  deviceAuth(): { username: string; password: string };
}>;

/** The record provisioning.ts persists; refuses anything the reader would refuse. */
export function linkedDeviceRecord(input: Omit<LinkedDeviceRecord, 'format' | 'identityKeyPair' | 'profileKey'>
  & { identityKeyPair: Uint8Array; profileKey: Uint8Array | null }): LinkedDeviceRecord {
  const record: LinkedDeviceRecord = { format: linkedDeviceFormat, aci: input.aci, deviceId: input.deviceId,
    registrationId: input.registrationId, identityKeyPair: Buffer.from(input.identityKeyPair).toString('base64'),
    profileKey: input.profileKey === null ? null : Buffer.from(input.profileKey).toString('base64'),
    deviceName: input.deviceName, devicePassword: input.devicePassword };
  if (!validRecord(record)) throw new Error('linked device record refused');
  return record;
}
function validRecord(value: unknown): value is LinkedDeviceRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  const keys = Object.keys(r);
  if (keys.length !== linkedDeviceRecordFields.length || !linkedDeviceRecordFields.every((k, i) => keys[i] === k)) return false;
  const { format, aci, deviceId, registrationId, identityKeyPair, profileKey, deviceName, devicePassword } = r;
  const profile = profileKey === null ? null : fromBase64(profileKey);
  return format === linkedDeviceFormat && isAci(aci) && typeof deviceId === 'number' && Number.isInteger(deviceId) && deviceId >= 2
    && typeof registrationId === 'number' && Number.isInteger(registrationId) && registrationId >= registrationIdRange.min
    && registrationId <= registrationIdRange.max && fromBase64(identityKeyPair) !== null
    && (profileKey === null || profile?.length === profileKeyLength)
    && typeof deviceName === 'string' && deviceName.length <= maxDeviceNameLength
    && typeof devicePassword === 'string' && devicePassword.length >= 16;
}

/** Reads the linked-device context from the encrypted store; the identity key pair is re-verified natively. */
export function readLinkedDevice(store: Pick<LinkedDeviceStore, 'get'>, native: Pick<LinkNative, 'identity'>): LinkedDeviceContext {
  let value: unknown;
  try { value = store.get(linkedDeviceNamespace, linkedDeviceRecordId); } catch { return Object.freeze({ state: 'unreadable' }); }
  if (value === undefined) return Object.freeze({ state: 'unlinked' });
  if (!validRecord(value)) return Object.freeze({ state: 'unreadable' });
  const pair = fromBase64(value.identityKeyPair) ?? Buffer.alloc(0);
  const identity = native.identity(pair);
  if (!identity) return Object.freeze({ state: 'unreadable' });
  const profile = value.profileKey === null ? null : fromBase64(value.profileKey);
  const { aci, deviceId, registrationId, devicePassword } = value;
  return Object.freeze({
    state: 'ready-for-initial-sync', aci, deviceId, registrationId,
    identityKeyPair: () => Buffer.from(pair),
    identityPublicKey: () => Buffer.from(identity.publicKey),
    profileKey: () => (profile === null ? null : Buffer.from(profile)),
    deviceAuth: () => ({ username: `${aci}.${deviceId}`, password: devicePassword }),
  });
}
