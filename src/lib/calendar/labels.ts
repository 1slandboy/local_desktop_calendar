/** Time labels (BUILD_V1.md 4.4) and accessible names. */
import type { Reminder } from '../api';
import { formatTime } from '../datetime';
import { isFirst, isLast, minutesOf, type Piece } from './split';

export function timeLabel(p: Piece): string {
  if (p.occ.allDay) return p.count > 1 ? `Day ${p.index + 1} of ${p.count}` : 'All day';
  const start = formatTime(minutesOf(p.occ.start));
  const end = formatTime(minutesOf(p.occ.end));
  if (isFirst(p) && isLast(p)) return `${start} – ${end}`;
  if (isFirst(p)) return `${start} →`;
  if (isLast(p)) return `→ ${end}`;
  return 'All day';
}

export const titleOf = (p: Piece) => p.occ.title || '(No title)';
export const plural = (n: number) => `${n} ${n === 1 ? 'event' : 'events'}`;
export const ariaOf = (p: Piece) => `${titleOf(p)}, ${timeLabel(p)} — details`;

const SHORT = { minutes: 'min', hours: 'h', days: 'd', weeks: 'wk' } as const;

/** A calendar's default notifications in the Calendars popover: `10 min, 1 d`, or `Off` when there are none. */
export const defaultsText = (list: readonly Reminder[]): string =>
  list.length ? list.map((r) => `${r.amount} ${SHORT[r.unit]}`).join(', ') : 'Off';
