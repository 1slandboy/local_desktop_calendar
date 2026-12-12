/** Splits occurrences into one piece per day they cover, in the order the views list them. */
import type { Occurrence } from '../api';
import { addDaysKey, daysBetween } from './dates';
import { LOOK_AHEAD_DAYS } from './range';

export interface Piece {
  occ: Occurrence;
  /** The day this piece is on. */
  day: string;
  /** 0-based position within the occurrence's days, and how many days it has. */
  index: number;
  count: number;
}

export const isFirst = (p: Piece) => p.index === 0;
export const isLast = (p: Piece) => p.index === p.count - 1;
/** All-day and multi-day events are drawn as solid bars. */
export const isBar = (p: Piece) => p.occ.allDay || p.count > 1;

/** Minutes since midnight of a 'YYYY-MM-DDTHH:MM' value. */
export const minutesOf = (value: string) => +value.slice(11, 13) * 60 + +value.slice(14, 16);

/** The days an occurrence covers. A timed end at exactly 00:00 belongs to the day before. */
export function daySpan(occ: Occurrence): { first: string; last: string } {
  const first = occ.start.slice(0, 10);
  let last = occ.end.slice(0, 10);
  if (!occ.allDay && minutesOf(occ.end) === 0) last = addDaysKey(last, -1);
  return { first, last: last < first ? first : last };
}

/** All-day and multi-day first, then continuations, then by start time (as the mockup). */
const rank = (p: Piece) => (isBar(p) ? -1 : isFirst(p) ? minutesOf(p.occ.start) : 0);

/** The pieces on each day of from..to (both included). Days without events are not in the map. */
export function piecesByDay(
  occurrences: readonly Occurrence[],
  from: string,
  to: string,
): Map<string, Piece[]> {
  const days = new Map<string, Piece[]>();
  for (const occ of occurrences) {
    const { first, last } = daySpan(occ);
    if (last < from || first > to) continue;
    // Most events are on one day: no date arithmetic for them.
    const count = first === last ? 1 : daysBetween(first, last) + 1;
    let day = first < from ? from : first;
    const end = last > to ? to : last;
    for (let index = day === first ? 0 : daysBetween(first, day); ; index++) {
      let list = days.get(day);
      if (!list) days.set(day, (list = []));
      list.push({ occ, day, index, count });
      if (day >= end) break;
      day = addDaysKey(day, 1);
    }
  }
  for (const list of days.values()) list.sort((a, b) => rank(a) - rank(b));
  return days;
}

/** The next `limit` events that start within 90 days after `day`, earliest day first ("Coming up"). */
export function upcoming(occurrences: readonly Occurrence[], day: string, limit = 4): Piece[] {
  const horizon = addDaysKey(day, LOOK_AHEAD_DAYS);
  return occurrences
    .filter((o) => o.start.slice(0, 10) > day && o.start.slice(0, 10) <= horizon)
    .map((occ): Piece => {
      const { first, last } = daySpan(occ);
      return { occ, day: first, index: 0, count: daysBetween(first, last) + 1 };
    })
    .sort((a, b) => a.day.localeCompare(b.day) || rank(a) - rank(b))
    .slice(0, limit);
}
