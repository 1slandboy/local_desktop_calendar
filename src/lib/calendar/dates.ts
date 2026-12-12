/** Date-key helpers for the calendar views ('YYYY-MM-DD'; weeks start on Sunday). */
import { addDays, fromKey, toKey } from '../datetime';

export const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export const addDaysKey = (key: string, n: number): string => toKey(addDays(fromKey(key), n));

const dayNumber = (key: string) =>
  Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10)) / 86_400_000;

/** Whole days from `a` to `b` (DST-proof). */
export const daysBetween = (a: string, b: string): number => dayNumber(b) - dayNumber(a);

export const weekStart = (key: string): string => addDaysKey(key, -fromKey(key).getDay());

/** "Mon, Nov 30" */
export function shortDate(key: string): string {
  const d = fromKey(key);
  return `${WEEKDAYS[d.getDay()].slice(0, 3)}, ${MONTH_NAMES[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
}
