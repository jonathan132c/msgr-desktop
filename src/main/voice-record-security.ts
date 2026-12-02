import { recordStates } from './voice-record.js';

/**
 * MSGR-14.13-DESKTOP: the recorder's security checks, split out of security.ts for the size gate and re-used
 * by it unchanged (security.ts re-exports the two host predicates, so callers are unchanged).
 */
export function mayRecordMediaRequest(url: string, entry: string): boolean {
  return entry.startsWith('file:///') && entry.endsWith('/voice-record-media.html') &&
    [entry, new URL('./voice-record-media.js', entry).href, new URL('./voice-record-worklet.js', entry).href].includes(url);
}
export function voiceRecordPermission(active: boolean, permission: string, entry: string, url: string | undefined,
  mainFrame: boolean, media: readonly unknown[] | undefined): boolean {
  return active && permission === 'media' && mainFrame && url === entry && mayRecordMediaRequest(entry, entry) &&
    media?.length === 1 && media[0] === 'audio';
}
export const voiceRef = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
export const integerBetween = (value: unknown, low: number, high = Number.MAX_SAFE_INTEGER) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= low && value <= high;
export function boundedRecordView(value: Record<string, unknown>): boolean {
  return value.schemaVersion === 1 && recordStates.some((state) => state === value.state) && integerBetween(value.revision, 0)
    && integerBetween(value.elapsed, 0, 600_000) && integerBetween(value.devices, 0, 32)
    && integerBetween(value.device, -2, Number(value.devices) - 1);
}
export function boundedRecordDevice(value: Record<string, unknown>): boolean {
  return value.schemaVersion === 1 && typeof value.label === 'string' && (value.found === true
    ? voiceRef(value.ref) && value.label.length <= 96 && !/[\u0000-\u001f\u007f-\u009f]/.test(value.label)
    : value.ref === '' && value.label === '' && value.selected === false);
}
/** Only dense, ordinary arrays of found device rows; `exactRow` is security.ts's closed-record check for one row. */
export function recordDevices(value: unknown, exactRow: (row: unknown) => boolean): boolean {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > 32 ||
      Reflect.ownKeys(value).length !== value.length + 1) return false;
  for (let i = 0; i < value.length; i++) {
    const field = Object.getOwnPropertyDescriptor(value, String(i));
    if (!field || !('value' in field) || !exactRow(field.value)) return false;
    const row = field.value as Record<string, unknown>;
    if (row.found !== true || !boundedRecordDevice(row)) return false;
  }
  return true;
}
