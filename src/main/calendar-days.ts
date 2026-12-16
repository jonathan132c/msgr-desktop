/**
 * MSGR-34.4-DESKTOP: the ONE owner of the local-calendar cutoffs behind a conversation timestamp (chats-boundary.ts timeLabel
 * builds the chat list / search / pinned-banner labels on it; the conversation day-and-time formatter that is Blocked By this
 * ticket consumes it too). Pure and import-free (no host module, no DOM, no environment or clock read): the clock is the
 * caller's `now`, so the module loads in any JS realm and a test pins every cutoff.
 *   - today: the same local calendar day, or a time ahead of `now` (a clock ahead of ours still reads as today);
 *   - yesterday: the previous local calendar day, even when under 24 hours ago;
 *   - days2to6: two to six calendar days ago;
 *   - days7plus: a week or more ago, with `otherYear` true when it is not in `now`'s local year.
 */
export type CalendarBucket = 'today' | 'yesterday' | 'days2to6' | 'days7plus';
const midnight = (t: number) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
export function calendarBucket(at: number, now: number): Readonly<{ bucket: CalendarBucket; otherYear: boolean }> {
  // Math.round: two local midnights are 23 or 25 hours apart across a DST change.
  const daysAgo = Math.round((midnight(now) - midnight(at)) / 86_400_000);
  const bucket: CalendarBucket = daysAgo <= 0 ? 'today' : daysAgo === 1 ? 'yesterday' : daysAgo < 7 ? 'days2to6' : 'days7plus';
  return Object.freeze({ bucket, otherYear: new Date(at).getFullYear() !== new Date(now).getFullYear() });
}
