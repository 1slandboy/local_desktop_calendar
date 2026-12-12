/** The quick add line, for example "Dinner Friday 7pm" (BUILD_V1.md 4.5). */
import type { EventInput, Reminder } from '../api';
import { formatTime, fromKey, toKey } from '../datetime';
import { addDaysKey, shortDate, WEEKDAYS } from './dates';

export interface QuickAdd {
  title: string;
  date: string;
  /** Minutes since midnight, or null for an all-day event. */
  time: number | null;
}

/** Marks where the time or date word was taken out. */
const GAP = '\uE000';

const TIME = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i;

/** Null for an empty line. With no date word the event goes on the selected day. */
export function parseQuickAdd(text: string, selected: string, today: string): QuickAdd | null {
  let rest = text.trim();
  if (!rest) return null;
  let date = selected;
  let time: number | null = null;

  const t = TIME.exec(rest);
  if (t && +t[1] >= 1 && +t[1] <= 12 && +(t[2] ?? 0) < 60) {
    time = ((+t[1] % 12) + (t[3].toLowerCase() === 'pm' ? 12 : 0)) * 60 + +(t[2] ?? 0);
    rest = rest.slice(0, t.index) + GAP + rest.slice(t.index + t[0].length);
  }

  const take = (word: RegExp) => {
    if (!word.test(rest)) return false;
    rest = rest.replace(word, GAP);
    return true;
  };
  if (take(/\btomorrow\b/i)) date = addDaysKey(today, 1);
  else if (take(/\btoday\b/i)) date = today;
  else {
    const now = fromKey(today).getDay();
    for (let i = 0; i < 7; i++) {
      const name = WEEKDAYS[i];
      if (take(new RegExp(`\\b(${name}|${name.slice(0, 3)})\\b(?!['\u2019])`, 'i'))) {
        date = addDaysKey(today, (i - now + 7) % 7 || 7); // today's own name means next week
        break;
      }
    }
  }

  if (rest.includes(GAP)) {
    // "at" / "on" before what was taken out goes with it, and so do the commas left without a neighbour.
    rest = rest
      .replace(/(?:\b(?:at|on)\s+)*\uE000/gi, '')
      .replace(/\s+,/g, ',')
      .replace(/,{2,}/g, ',')
      .replace(/^[\s,]+|[\s,]+$/g, '');
  }
  rest = rest.replace(/\s{2,}/g, ' ').trim();
  const trailing = /(^|\s+)(at|on)$/i;
  while (trailing.test(rest)) rest = rest.replace(trailing, '').trim();
  return { title: rest || 'New event', date, time };
}

const two = (n: number) => String(n).padStart(2, '0');
const local = (d: Date) => `${toKey(d)}T${two(d.getHours())}:${two(d.getMinutes())}`;

/** Start and end of a one-hour event. The hour is real time, so it may end the next day. */
export function oneHour(date: string, minutes: number): { start: string; end: string } {
  const day = fromKey(date);
  const at = new Date(day);
  at.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  const start = local(at);
  let end = local(new Date(at.getTime() + 3_600_000));
  // When the clock goes back, one real hour later can read the same as the start: use the clock hour then.
  if (end <= start)
    end = local(new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes + 60));
  return { start, end };
}

export function quickAddInput(
  q: QuickAdd,
  calendarId: number,
  reminders: Reminder[],
  timeZone: string,
): EventInput {
  const base = { calendarId, title: q.title, reminders };
  if (q.time === null) return { ...base, allDay: true, start: q.date, end: q.date };
  return { ...base, allDay: false, ...oneHour(q.date, q.time), tzStart: timeZone };
}

/** `Added "Dinner" · Fri, Dec 4 at 7:00 PM` */
export function quickAddToast(q: QuickAdd, hidden: boolean): string {
  const at = q.time === null ? '' : ` at ${formatTime(q.time)}`;
  const note = hidden ? ' · Personal is hidden' : '';
  return `Added "${q.title}" · ${shortDate(q.date)}${at}${note}`;
}
