import type { readApplied } from './sync.js';

/** messages.ts group-send helpers (MSGR-14.1-DESKTOP), split out of messages.ts unchanged; pure, no state, nothing logs. */
/** `fn` over `items`, at most `limit` at a time (one slice after another), results in order; stops after a slice with a `failed` result. */
export async function windowed<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>, failed: (r: R) => boolean): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length && !out.some(failed); i += limit) out.push(...await Promise.all(items.slice(i, i + limit).map(fn)));
  return out;
}
export type Applied = ReturnType<typeof readApplied>;
/** `aci` is an active (not pending) member of the synced group `groupId`, whose conversation is not blocked. */
export const activeIn = (applied: Applied, groupId: string | null | undefined, aci: string): boolean => {
  const group = applied?.groups.find((g) => g.groupId === groupId), conv = applied?.conversations.find((c) => c.kind === 'group' && c.groupId === groupId);
  return !!group && !!conv && !conv.blocked && group.members.some((m) => m.aci === aci && m.role !== 'pending');
};
