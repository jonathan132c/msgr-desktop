/**
 * The profile answers' response bounds (MSGR-15.18-DESKTOP profiles.view and MSGR-15.9-DESKTOP call.peer; MSGR-15.1-DESKTOP
 * the own-profile editor), split out of security.ts unchanged for the size gate and used by its dispatcher; the view's field
 * shape is shared by security.ts (profiles.view) and call-security.ts (call.peer).
 */
export const profileView = Object.freeze({ schemaVersion: 'number', state: 'string', width: 'number', height: 'number', rgba: 'string',
  found: 'boolean', name: 'string', about: 'string', members: 'number', revision: 'number' } as const);
export type ProfileView = { schemaVersion: number; state: string; width: number; height: number; rgba: string;
  found: boolean; name: string; about: string; members: number; revision: number };
export const profileMemberLimit = 1000; // Relay and desktop group roster limit.
const natural = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
export function boundedProfileView(value: Record<string, unknown>): boolean {
  const { state, width, height, rgba, found, name, about, members, revision } = value;
  if (value.schemaVersion !== 1 || typeof name !== 'string' || name.length > 4096 || typeof about !== 'string' || about.length > 4096
    || !natural(members) || Number(members) > profileMemberLimit || !natural(revision)
    || (found === true ? !name || state === 'protected' : name !== '' || about !== '' || members !== 0)) return false;
  if (state === 'protected' || state === 'none') return width === 0 && height === 0 && rgba === '';
  if (state !== 'ready' || found !== true || !natural(width) || !natural(height)
    || Number(width) < 1 || Number(width) > 160 || Number(height) < 1 || Number(height) > 160 || typeof rgba !== 'string') return false;
  const size = Number(width) * Number(height) * 4;
  if (rgba.length !== Math.ceil(size / 3) * 4) return false;
  const bytes = Buffer.from(rgba, 'base64');
  return bytes.length === size && bytes.toString('base64') === rgba;
}
/** MSGR-15.1-DESKTOP: the own-profile editor answers words from closed sets and the bounded prefill text only. */
export const profileEditStates: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'profiles.editView': ['ready', 'unavailable'], 'profiles.pickPicture': ['picked', 'none', 'refused', 'unsupported', 'failed', 'unavailable'],
  'profiles.editSave': ['saved', 'refused', 'picture', 'upload', 'rejected', 'offline', 'failed', 'unavailable'] });
export function boundedProfileEdit(channel: string, value: Record<string, unknown>): boolean {
  if (value.schemaVersion !== 1 || !profileEditStates[channel]?.includes(value.state as string)) return false;
  return channel !== 'profiles.editView' || ((value.name as string).length <= 4096 && (value.about as string).length <= 4096
    && ['none', 'set', 'unknown', 'picked'].includes(value.picture as string) && (value.state === 'ready' || (value.name === '' && value.about === '')));
}
