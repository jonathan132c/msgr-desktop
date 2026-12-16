import { calendarBucket } from './calendar-days.js';

/**
 * MSGR-34.3-DESKTOP: the ONE owner of the transcript's time-gap rule and its day-and-time separator label (pure: no DOM,
 * electron, node: module or clock read; the only import is calendar-days.ts, the cutoffs' single owner, so this module
 * does no day arithmetic of its own). The renderer cannot load dist/main, so search-boundary.ts computes each row's tier
 * and label here and relays them (messages.list `gapAbove` / `dayLabel`); no raw timestamp crosses.
 *   - the gap above a message is `default` (under wideAfterMs), `wide` (wideAfterMs up to and INCLUDING pauseAfterMs) or
 *     `pause` (strictly more than pauseAfterMs, and the first message of a conversation): a `pause` row carries a label;
 *   - an earlier-than-previous timestamp (an out-of-order sender clock) is `default`.
 * The label is local 24-hour HH:MM after ' · ': Today, Yesterday, a full weekday (2..6 calendar days ago), or the weekday
 * with the date (7+ days; the year only when it is not now's).
 */
export type GapAbove = 'default' | 'wide' | 'pause';
export const wideAfterMs = 20 * 60_000;
export const pauseAfterMs = 2 * 3_600_000;
/** The pixel gaps the board specifies for the two wider tiers (the renderer's time-gaps.css holds the same values). */
export const gapPx = Object.freeze({ wide: 12, pause: 20 });
export const labelSeparator = ' · ';
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => String(n).padStart(2, '0');

/** The spacing above a message sent at `at`, given the previous message's time (null = the first message of the conversation). */
export function spacingRule(previousAt: number | null, at: number): Readonly<{ gap: GapAbove; label: boolean }> {
  if (previousAt === null) return Object.freeze({ gap: 'pause' as const, label: true });
  const d = at - previousAt;
  if (d > pauseAfterMs) return Object.freeze({ gap: 'pause' as const, label: true });
  if (d >= wideAfterMs) return Object.freeze({ gap: 'wide' as const, label: false });
  return Object.freeze({ gap: 'default' as const, label: false });
}

/** "Today · 14:02", "Yesterday · 23:30", "Monday · 14:02", "Thursday, Dec 3 · 14:02", "Saturday, Dec 6, 2025 · 14:02". */
export function dayTimeLabel(at: number, now: number): string {
  const { bucket, otherYear } = calendarBucket(at, now), d = new Date(at);
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`, weekday = weekdays[d.getDay()] as string;
  const day = bucket === 'today' ? 'Today' : bucket === 'yesterday' ? 'Yesterday' : bucket === 'days2to6' ? weekday
    : `${weekday}, ${months[d.getMonth()]} ${d.getDate()}${otherYear ? `, ${d.getFullYear()}` : ''}`;
  return `${day}${labelSeparator}${clock}`;
}

/** Each row's gap tier and (for `pause`) label; row 0's previous message is `before` (null = it is the conversation's first). */
export function timeGapRows(msgs: readonly { at: number }[], before: number | null, now: number): readonly Readonly<{ gapAbove: GapAbove; dayLabel: string }>[] {
  return msgs.map((m, i) => {
    const { gap, label } = spacingRule(i === 0 ? before : (msgs[i - 1] as { at: number }).at, m.at);
    return Object.freeze({ gapAbove: gap, dayLabel: label ? dayTimeLabel(m.at, now) : '' });
  });
}

const labelGrammar = new RegExp(`^(Today|Yesterday|(${weekdays.join('|')})(, (${months.join('|')}) [1-9][0-9]?(, [0-9]{4})?)?) · [0-2][0-9]:[0-5][0-9]$`);
/** The dispatcher's re-derivation of messages.list's two fields (every other channel passes). */
export function timeGapsResponseOk(channel: string, response: Record<string, unknown>): boolean {
  if (channel !== 'messages.list') return true;
  const { gapAbove, dayLabel, found } = response;
  if (typeof gapAbove !== 'string' || typeof dayLabel !== 'string') return false;
  if (found !== true) return gapAbove === '' && dayLabel === '';
  if (gapAbove !== 'default' && gapAbove !== 'wide' && gapAbove !== 'pause') return false;
  return (dayLabel !== '') === (gapAbove === 'pause') && dayLabel.length <= 64 && (dayLabel === '' || labelGrammar.test(dayLabel));
}
