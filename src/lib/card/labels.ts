/** The summary card's text lines (BUILD_V1.md 4.7), worded as in the mockup. No time-zone arithmetic: the
 * occurrence's times are already in the system zone, the event's are as entered. */
import type { CalendarEvent, Occurrence, Reminder } from '../api';
import { addDaysKey, daysBetween, MONTH_NAMES, shortDate, WEEKDAYS } from '../calendar/dates';
import { formatTime, fromKey } from '../datetime';
import { zoneLabel } from '../editor/form';

const time = (value: string) => formatTime(+value.slice(11, 13) * 60 + +value.slice(14, 16));

/** "Monday, November 30" */
function longDay(value: string): string {
  const d = fromKey(value.slice(0, 10));
  return `${WEEKDAYS[d.getDay()]}, ${MONTH_NAMES[d.getMonth()]} ${d.getDate()}`;
}

/** "Nov 30" */
function shortDay(value: string): string {
  const d = fromKey(value.slice(0, 10));
  return `${MONTH_NAMES[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
}

export function whenLine({ allDay, start, end }: Pick<Occurrence, 'allDay' | 'start' | 'end'>) {
  const oneDay = start.slice(0, 10) === end.slice(0, 10);
  if (allDay) return oneDay ? longDay(start) : `${shortDay(start)} – ${shortDay(end)}`;
  return oneDay
    ? `${longDay(start)} · ${time(start)} – ${time(end)}`
    : `${shortDay(start)}, ${time(start)} – ${shortDay(end)}, ${time(end)}`;
}

/** `dates`: the occurrence's date where it was entered and the date it shows on here. When they differ, the line
 * says the entered date, so that the weekday, the repeat line and its dates make sense. */
export function zoneLine(
  e: Pick<CalendarEvent, 'allDay' | 'start' | 'end' | 'tzStart' | 'tzEnd'>,
  system: string,
  dates?: { entered: string; shown: string },
): string {
  if (e.allDay || !e.tzStart) return '';
  const tzEnd = e.tzEnd ?? e.tzStart;
  if (e.tzStart === system && tzEnd === system) return '';
  let from = time(e.start);
  let to = time(e.end);
  if (dates && dates.entered !== dates.shown) {
    // Whole days between the stored dates: no zone arithmetic.
    const days = daysBetween(e.start.slice(0, 10), e.end.slice(0, 10));
    from = `${shortDate(dates.entered)}, ${from}`;
    if (days) to = `${shortDate(addDaysKey(dates.entered, days))}, ${to}`;
  }
  return (
    `Entered as ${from} ${zoneLabel(e.tzStart)} – ${to} ${zoneLabel(tzEnd)}; ` +
    `shown in ${zoneLabel(system)} time`
  );
}

const UNIT = { daily: 'days', weekly: 'weeks', monthly: 'months', yearly: 'years' } as const;
const FREQ = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' } as const;

/** "Weekly on Mon, until Dec 31". Weekdays and dates are the series' own (its start zone). */
export function repeatLine({ start, repeat }: Pick<CalendarEvent, 'start' | 'repeat'>): string {
  if (!repeat) return '';
  const { freq, interval, weekdays, until, count } = repeat;
  const first = fromKey(start.slice(0, 10));
  let line: string = interval > 1 ? `Every ${interval} ${UNIT[freq]}` : FREQ[freq];
  if (freq === 'weekly') {
    const days = weekdays.length ? weekdays : [first.getDay()];
    line += ` on ${days.map((d) => WEEKDAYS[d].slice(0, 3)).join(', ')}`;
  } else if (freq === 'monthly') line += ` on day ${first.getDate()}`;
  else if (freq === 'yearly') line += ` on ${shortDay(start)}`;
  if (until) line += `, until ${shortDay(until)}`;
  else if (count != null) line += `, ${count} ${count === 1 ? 'time' : 'times'}`;
  return line;
}

export function reminderLine(reminders: readonly Reminder[]): string {
  if (!reminders.length) return '';
  const each = reminders.map(
    (r) => `${r.amount} ${r.amount === 1 ? r.unit.slice(0, -1) : r.unit} before`,
  );
  return `Pop-up: ${each.join(', ')}`;
}
