/** The event editor's form and its rules (BUILD_V1.md 4.6). Pure: no DOM, no calls, and no time-zone
 * arithmetic (the core's check_event does that). */
import type {
  Attachment,
  Calendar,
  CalendarEvent,
  EventInput,
  Freq,
  PickedFile,
  Reminder,
  ReminderUnit,
  Repeat,
} from '../api';
import { addDaysKey, daysBetween, shortDate } from '../calendar/dates';
import { formatTime, fromKey, toKey } from '../datetime';

export const LIMITS = {
  title: 500,
  location: 500,
  description: 20_000,
  reminders: 10,
  files: 20,
  amount: { min: 0, max: 999 },
  interval: { min: 1, max: 99 },
  count: { min: 1, max: 999 },
} as const;

/** The eight event colours (the core refuses any other). */
export const EVENT_COLORS = [
  '#ff7a7a',
  '#ffb86b',
  '#ffe066',
  '#6fe3a0',
  '#5ce1e6',
  '#6ec1ff',
  '#c79bff',
  '#ff8fc8',
] as const;

export type Preset = 'none' | Freq | 'custom';
export type EndMode = 'never' | 'on' | 'after';

/** A notification row while it is being typed. */
export interface ReminderRow {
  amount: string;
  unit: ReminderUnit;
}

export interface Form {
  title: string;
  calendarId: number;
  color: string | null;
  allDay: boolean;
  startDate: string;
  /** Minutes since midnight (kept while All day is ticked). */
  startTime: number;
  endDate: string;
  endTime: number;
  zoneStart: string;
  zoneEnd: string;
  preset: Preset;
  /** Custom only. */
  unit: Freq;
  interval: string;
  /** Custom weekly only; empty means the start's weekday. */
  weekdays: number[];
  endMode: EndMode;
  until: string;
  count: string;
  location: string;
  description: string;
  reminders: ReminderRow[];
  /** Once true, switching the calendar keeps the notifications. */
  remindersTouched: boolean;
  /** Attachments that are already stored (on this event, or on the one being duplicated). */
  stored: Attachment[];
  /** Newly picked files. */
  added: PickedFile[];
}

/** A whole number within the limits; anything unreadable gives `min`. */
export function clampInt(text: string, { min, max }: { min: number; max: number }): number {
  const n = Math.floor(Number(text));
  return text.trim() === '' || !Number.isFinite(n) ? min : Math.min(max, Math.max(min, n));
}

export const weekdayOf = (date: string) => fromKey(date).getDay();

const rows = (list: readonly Reminder[]): ReminderRow[] =>
  list.map((r) => ({ amount: String(r.amount), unit: r.unit }));

/** Stored notifications as editable rows (also the calendars' defaults). */
export const reminderRows = rows;

/** Typed rows as notifications to store: an unreadable amount becomes the minimum, a large one the maximum. */
export const toReminders = (list: readonly ReminderRow[]): Reminder[] =>
  list.map((r) => ({ amount: clampInt(r.amount, LIMITS.amount), unit: r.unit }));

/**
 * The calendar new events go to: Personal, or the first visible one when Personal is hidden. When every calendar is
 * hidden Personal is kept (the save then says the event went to a hidden calendar).
 */
export function defaultCalendar(calendars: readonly Calendar[]): Calendar | undefined {
  const personal = calendars.find((c) => c.name === 'Personal') ?? calendars[0];
  if (!personal?.hidden) return personal;
  return calendars.find((c) => !c.hidden) ?? personal;
}

export function newForm(day: string, zone: string, calendar: Calendar): Form {
  return {
    title: '',
    calendarId: calendar.id,
    color: null,
    allDay: false,
    startDate: day,
    startTime: 9 * 60,
    endDate: day,
    endTime: 10 * 60,
    zoneStart: zone,
    zoneEnd: zone,
    preset: 'none',
    unit: 'weekly',
    interval: '1',
    weekdays: [],
    endMode: 'never',
    until: '',
    count: '10',
    location: '',
    description: '',
    reminders: rows(calendar.reminders),
    remindersTouched: false,
    stored: [],
    added: [],
  };
}

/** No weekday but the start's is kept as none, so that it follows the start date. */
const followStart = (weekdays: readonly number[], startDate: string): number[] =>
  weekdays.length === 1 && weekdays[0] === weekdayOf(startDate) ? [] : [...weekdays];

/** A stored rule as the form's fields. A preset is interval 1 and, weekly, no weekday but the start's. */
function repeatFields(repeat: Repeat | null, startDate: string): Partial<Form> {
  if (!repeat) return {};
  const interval = repeat.interval ?? 1;
  const weekdays = followStart(repeat.weekdays ?? [], startDate);
  const plain = interval === 1 && (repeat.freq !== 'weekly' || weekdays.length === 0);
  return {
    preset: plain ? repeat.freq : 'custom',
    unit: repeat.freq,
    interval: String(interval),
    weekdays: plain ? [] : weekdays,
    endMode: repeat.until ? 'on' : repeat.count != null ? 'after' : 'never',
    until: repeat.until ?? '',
    ...(repeat.count != null ? { count: String(repeat.count) } : {}),
  };
}

const minutesIn = (value: string) => +value.slice(11, 13) * 60 + +value.slice(14, 16);

/** The stored event (for a series: its own start and end, not the clicked date). */
export function formFromEvent(e: CalendarEvent, zone: string): Form {
  const startDate = e.start.slice(0, 10);
  const blank = newForm(startDate, zone, {
    id: e.calendarId,
    name: '',
    color: '',
    position: 0,
    hidden: false,
    reminders: [],
  });
  return {
    ...blank,
    title: e.title,
    color: e.color,
    allDay: e.allDay,
    endDate: e.end.slice(0, 10),
    ...(e.allDay ? {} : { startTime: minutesIn(e.start), endTime: minutesIn(e.end) }),
    zoneStart: e.tzStart ?? zone,
    zoneEnd: e.tzEnd ?? e.tzStart ?? zone,
    ...repeatFields(e.repeat, startDate),
    location: e.location,
    description: e.description,
    reminders: rows(e.reminders),
    remindersTouched: true,
    stored: e.attachments.map((a) => ({ ...a })),
  };
}

/** Duplicate: the same content as a new event, "… (copy)". */
export function copyForm(form: Form): Form {
  const suffix = ' (copy)';
  const title = (form.title.trim() || '(No title)').slice(0, LIMITS.title - suffix.length);
  return {
    ...form,
    title: title + suffix,
    weekdays: [...form.weekdays],
    reminders: form.reminders.map((r) => ({ ...r })),
    remindersTouched: true,
    stored: [...form.stored],
    added: [...form.added],
  };
}

/** The end date moves by as much as the start date. */
export function setStartDate(form: Form, date: string): Form {
  return {
    ...form,
    startDate: date,
    endDate: addDaysKey(form.endDate, daysBetween(form.startDate, date)),
  };
}

/** An event shorter than 24 hours keeps its duration, whichever day it ends on. */
export function setStartTime(form: Form, startTime: number): Form {
  const length = daysBetween(form.startDate, form.endDate) * 1440 + form.endTime - form.startTime;
  if (length <= 0 || length >= 1440) return { ...form, startTime };
  const end = startTime + length;
  return {
    ...form,
    startTime,
    endTime: end % 1440,
    endDate: addDaysKey(form.startDate, Math.floor(end / 1440)),
  };
}

/** A new event whose notifications were not touched takes the new calendar's defaults. */
export function setCalendar(form: Form, calendar: Calendar, isNew: boolean): Form {
  return {
    ...form,
    calendarId: calendar.id,
    reminders: isNew && !form.remindersTouched ? rows(calendar.reminders) : form.reminders,
  };
}

export function setPreset(form: Form, preset: Preset): Form {
  const unit =
    preset === 'custom' && form.preset !== 'none' && form.preset !== 'custom'
      ? form.preset
      : form.unit;
  return { ...form, preset, unit };
}

/** "On date" starts with a date one month after the start. */
export function setEndMode(form: Form, endMode: EndMode): Form {
  let until = form.until;
  if (endMode === 'on' && (!until || until < form.startDate)) {
    const d = fromKey(form.startDate);
    const last = new Date(d.getFullYear(), d.getMonth() + 2, 0).getDate();
    until = toKey(new Date(d.getFullYear(), d.getMonth() + 1, Math.min(d.getDate(), last)));
  }
  return { ...form, endMode, until };
}

/** The weekday toggles that show as pressed. */
export const shownWeekdays = (form: Form): number[] =>
  form.weekdays.length ? form.weekdays : [weekdayOf(form.startDate)];

export function toggleWeekday(form: Form, day: number): Form {
  const days = shownWeekdays(form);
  const weekdays = days.includes(day) ? days.filter((d) => d !== day) : [...days, day].sort();
  return { ...form, weekdays: followStart(weekdays, form.startDate) };
}

export function toRepeat(form: Form): Repeat | null {
  if (form.preset === 'none') return null;
  const custom = form.preset === 'custom';
  const freq: Freq = form.preset === 'custom' ? form.unit : form.preset;
  return {
    freq,
    interval: custom ? clampInt(form.interval, LIMITS.interval) : 1,
    weekdays: custom && freq === 'weekly' ? followStart(form.weekdays, form.startDate) : [],
    until: form.endMode === 'on' && form.until ? form.until : null,
    count: form.endMode === 'after' ? clampInt(form.count, LIMITS.count) : null,
  };
}

const pad = (n: number) => String(n).padStart(2, '0');
const local = (date: string, minutes: number) =>
  `${date}T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

/** What is saved. `savedFiles` are the ids this event already has (null: a new event, so stored ones are copied). */
export function toInput(form: Form, savedFiles: readonly number[] | null): EventInput {
  const kept = form.stored.map((a) => a.id);
  const add = form.added.map((f) => f.token);
  const copy = savedFiles ? [] : kept;
  const remove = (savedFiles ?? []).filter((id) => !kept.includes(id));
  return {
    calendarId: form.calendarId,
    // The core refuses an empty title.
    title: form.title.trim() || '(No title)',
    color: form.color,
    location: form.location,
    description: form.description,
    allDay: form.allDay,
    start: form.allDay ? form.startDate : local(form.startDate, form.startTime),
    end: form.allDay ? form.endDate : local(form.endDate, form.endTime),
    tzStart: form.allDay ? null : form.zoneStart,
    tzEnd: form.allDay ? null : form.zoneEnd,
    repeat: toRepeat(form),
    reminders: toReminders(form.reminders),
    ...(add.length || copy.length || remove.length
      ? {
          attachments: {
            ...(add.length ? { add } : {}),
            ...(copy.length ? { copy } : {}),
            ...(remove.length ? { remove } : {}),
          },
        }
      : {}),
  };
}

/** Compared with the value taken when the form opened, to know whether anything changed. */
export const snapshot = (form: Form, savedFiles: readonly number[] | null): string =>
  JSON.stringify(toInput(form, savedFiles));

const ZONES: [string, string][] = [
  ['Asia/Seoul', 'Seoul'],
  ['Asia/Tokyo', 'Tokyo'],
  ['Asia/Shanghai', 'Shanghai'],
  ['Asia/Singapore', 'Singapore'],
  ['Australia/Sydney', 'Sydney'],
  ['Pacific/Fiji', 'Fiji'],
  ['Europe/London', 'London'],
  ['Europe/Paris', 'Paris'],
  ['America/New_York', 'New York'],
  ['America/Chicago', 'Chicago'],
  ['America/Los_Angeles', 'Los Angeles'],
  ['UTC', 'UTC'],
];

export const zoneLabel = (zone: string) =>
  ZONES.find(([id]) => id === zone)?.[1] ?? zone.split('/').at(-1)!.replaceAll('_', ' ');

/** The system zone first, then the offered ones, then any stored zone that is not among them. */
export function zoneOptions(system: string, ...stored: string[]) {
  const ids = [...new Set([system, ...ZONES.map(([id]) => id), ...stored])];
  return ids.map((value) => ({ value, label: zoneLabel(value) }));
}

/** "In your time: Mon, Nov 30 6:00 AM – 7:00 AM", from the core's answer. */
export function yourTimeLine(start: string, end: string): string {
  const [a, b] = [start.slice(0, 10), end.slice(0, 10)];
  const endTime = formatTime(minutesIn(end));
  const to = a === b ? endTime : `${shortDate(b)} ${endTime}`;
  return `In your time: ${shortDate(a)} ${formatTime(minutesIn(start))} – ${to}`;
}
