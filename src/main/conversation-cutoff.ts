import type { DeviceStore } from './device-store.js';

type Store = Pick<DeviceStore, 'get'>;
export const directCutoffId = (peer: string) => `direct-disband/${peer}`;
export const wipedGroupId = (group: string) => `wiped-group/${group}`;

export function directCutoff(store: Store, peer: string): number | null {
  const v = store.get('inbox', directCutoffId(peer));
  if (v === undefined || v === null) return null;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new Error('direct disband state unreadable');
  return v;
}

export function groupWasDisbanded(store: Store, group: string): boolean {
  return store.get('inbox', wipedGroupId(group)) === true;
}
