/** Small, dependency-free date helpers for the pickers. Dates are 'YYYY-MM-DD' keys; times are minutes since midnight. */

const MONTHS = [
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
];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const pad = (n: number) => String(n).padStart(2, '0');

export function toKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const KEY = /^\d{4}-\d{2}-\d{2}$/;

export function isValidKey(key: string): boolean {
  if (!KEY.test(key)) return false;
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  date.setFullYear(y); // years below 100 are not mapped to 19xx
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

/** Parses 'YYYY-MM-DD'. An invalid key gives an Invalid Date (check with isValidKey). */
export function fromKey(key: string): Date {
  if (!isValidKey(key)) return new Date(NaN);
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  date.setFullYear(y);
  return date;
}

export function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

export function addMonths(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth() + n, 1);
}

export function todayKey(now: Date = new Date()): string {
  return toKey(now);
}

/** "Mon, Nov 30, 2026" */
export function longDate(key: string): string {
  if (!isValidKey(key)) return '';
  const d = fromKey(key);
  return `${DAYS[d.getDay()]}, ${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}, ${d.getFullYear()}`;
}

export function monthTitle(d: Date): string {
  return `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

export interface DayCell {
  key: string;
  day: number;
  inMonth: boolean;
}

/** The weeks (Sunday first) that cover the month containing `month`. */
export function monthGrid(month: Date): DayCell[] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = addDays(first, -first.getDay());
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const rows = Math.ceil((first.getDay() + daysInMonth) / 7);
  const cells: DayCell[] = [];
  for (let i = 0; i < rows * 7; i++) {
    const d = addDays(start, i);
    cells.push({ key: toKey(d), day: d.getDate(), inMonth: d.getMonth() === month.getMonth() });
  }
  return cells;
}

/** "9:00 AM" */
export function formatTime(minutes: number): string {
  const h24 = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  const suffix = h24 < 12 ? 'AM' : 'PM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${pad(m)} ${suffix}`;
}

/** "15 min", "1 hr", "1.5 hr" */
export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round((minutes / 60) * 100) / 100;
  return `${hours} hr`;
}

export interface TimeOption {
  value: number;
  label: string;
}

/**
 * 15-minute list. With `after` set (an end-time list) only later times are offered and each shows
 * its duration, e.g. "11:00 AM (1 hr)". The current value is always included, even off the grid.
 */
export function timeOptions(current: number, after?: number): TimeOption[] {
  const values = new Set<number>();
  for (let m = 0; m < 24 * 60; m += 15) {
    if (after === undefined || m > after) values.add(m);
  }
  if (Number.isFinite(current)) values.add(current);
  return [...values]
    .sort((a, b) => a - b)
    .map((value) => ({
      value,
      label:
        after === undefined || value <= after
          ? formatTime(value)
          : `${formatTime(value)} (${formatDuration(value - after)})`,
    }));
}
