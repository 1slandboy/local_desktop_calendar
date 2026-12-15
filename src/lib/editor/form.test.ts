import { describe, expect, it } from 'vitest';
import type { Calendar, CalendarEvent, Repeat } from '../api';
import {
  copyForm,
  defaultCalendar,
  formFromEvent,
  newForm,
  reminderRows,
  setCalendar,
  setEndMode,
  setPreset,
  setStartDate,
  setStartTime,
  shownWeekdays,
  snapshot,
  toggleWeekday,
  toInput,
  toReminders,
  toRepeat,
  yourTimeLine,
  zoneOptions,
} from './form';

const work: Calendar = {
  id: 1,
  name: 'Work',
  color: '#6ec1ff',
  position: 0,
  hidden: false,
  reminders: [{ amount: 1, unit: 'days' }],
};
const personal: Calendar = {
  ...work,
  id: 2,
  name: 'Personal',
  reminders: [{ amount: 10, unit: 'minutes' }],
};
// 2026-11-30 is a Monday.
const form = () => newForm('2026-11-30', 'Asia/Seoul', personal);

const stored = (patch: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 7,
  uid: 'u',
  calendarId: 1,
  title: 'Stand-up',
  color: null,
  location: '',
  description: '',
  allDay: false,
  start: '2026-11-30T09:30',
  end: '2026-11-30T09:45',
  tzStart: 'Europe/Paris',
  tzEnd: 'Europe/Paris',
  repeat: null,
  reminders: [],
  attachments: [{ id: 4, fileName: 'a.txt', size: 1, canOpen: true }],
  deletedOccurrences: 0,
  createdAt: 0,
  updatedAt: 0,
  ...patch,
});

describe('defaults', () => {
  it('is 9 to 10 on the day, in Personal, with its notifications', () => {
    expect(defaultCalendar([work, personal])).toBe(personal);
    expect(toInput(form(), null)).toEqual({
      calendarId: 2,
      title: '(No title)',
      color: null,
      location: '',
      description: '',
      allDay: false,
      start: '2026-11-30T09:00',
      end: '2026-11-30T10:00',
      tzStart: 'Asia/Seoul',
      tzEnd: 'Asia/Seoul',
      repeat: null,
      reminders: [{ amount: 10, unit: 'minutes' }],
    });
  });

  it('sends dates and no zones for an all-day event', () => {
    const input = toInput({ ...form(), allDay: true }, null);
    expect([input.start, input.end, input.tzStart, input.tzEnd]).toEqual([
      '2026-11-30',
      '2026-11-30',
      null,
      null,
    ]);
  });
});

describe('moving the start', () => {
  it('moves the end date by the same amount', () => {
    const f = setStartDate({ ...form(), endDate: '2026-12-02' }, '2026-12-30');
    expect([f.startDate, f.endDate]).toEqual(['2026-12-30', '2027-01-01']);
  });

  it('keeps the duration on a same-day event', () => {
    const f = setStartTime({ ...form(), endTime: 10 * 60 + 30 }, 14 * 60);
    expect([f.endTime, f.endDate]).toEqual([15 * 60 + 30, '2026-11-30']);
  });

  it('carries the duration past midnight', () => {
    const f = setStartTime(form(), 23 * 60 + 30);
    expect([f.endTime, f.endDate]).toEqual([30, '2026-12-01']);
  });

  it('keeps the duration of a short event that ends the next day', () => {
    const night = { ...form(), startTime: 22 * 60, endDate: '2026-12-01', endTime: 60 };
    const f = setStartTime(night, 20 * 60);
    expect([f.startTime, f.endDate, f.endTime]).toEqual([1200, '2026-11-30', 23 * 60]);
  });

  it('leaves the end alone on a multi-day event', () => {
    expect(setStartTime({ ...form(), endDate: '2026-12-01' }, 0).endTime).toBe(600);
  });
});

describe('calendar switching', () => {
  it("takes the new calendar's notifications for an untouched new event only", () => {
    const one = [{ amount: '1', unit: 'days' }];
    const ten = [{ amount: '10', unit: 'minutes' }];
    expect(setCalendar(form(), work, true).reminders).toEqual(one);
    expect(setCalendar({ ...form(), remindersTouched: true }, work, true).reminders).toEqual(ten);
    expect(setCalendar(form(), work, false).reminders).toEqual(ten);
  });
});

describe('repeat', () => {
  const read = (repeat: Repeat) =>
    formFromEvent(stored({ repeat: repeat as Required<Repeat> }), 'UTC');
  const weekly = { freq: 'weekly' as const, interval: 1, until: null, count: null };

  it('reads interval 1 with only the start weekday as a preset', () => {
    expect(read({ ...weekly, weekdays: [1] }).preset).toBe('weekly');
    expect(read({ ...weekly, freq: 'monthly', weekdays: [] }).preset).toBe('monthly');
  });

  it('reads anything else as Custom', () => {
    expect(read({ ...weekly, weekdays: [2] }).preset).toBe('custom');
    expect(read({ ...weekly, weekdays: [1, 3] }).preset).toBe('custom');
    expect(read({ ...weekly, freq: 'daily', interval: 2, weekdays: [] }).preset).toBe('custom');
  });

  it('round-trips the rule and its end', () => {
    for (const repeat of [
      { freq: 'weekly', interval: 2, weekdays: [1, 4], until: null, count: 5 },
      { freq: 'yearly', interval: 1, weekdays: [], until: '2027-01-01', count: null },
      { freq: 'daily', interval: 3, weekdays: [], until: null, count: null },
    ] satisfies Repeat[])
      expect(toRepeat(read(repeat))).toEqual(repeat);
  });

  it('a stored weekday that is the start day follows the start, also every N weeks', () => {
    const f = read({ ...weekly, interval: 2, weekdays: [1] });
    expect([f.preset, f.weekdays]).toEqual(['custom', []]);
    const moved = setStartDate(f, '2026-12-01');
    expect(shownWeekdays(moved)).toEqual([2]);
    expect(toRepeat(moved)?.weekdays).toEqual([]);
  });

  it('toggling back to only the start day follows the start again', () => {
    const custom = setPreset(form(), 'custom');
    expect(toggleWeekday(toggleWeekday(custom, 3), 3).weekdays).toEqual([]);
  });

  it('a weekly preset follows the start date', () => {
    expect(toRepeat({ ...form(), preset: 'weekly' })?.weekdays).toEqual([]);
  });

  it('toggles weekdays from the start weekday', () => {
    const custom = setPreset(form(), 'custom');
    expect(shownWeekdays(custom)).toEqual([1]);
    const both = toggleWeekday(custom, 3);
    expect(toRepeat(both)?.weekdays).toEqual([1, 3]);
    expect(toRepeat(toggleWeekday(both, 3))?.weekdays).toEqual([]);
  });

  it('Custom starts from the preset it replaces', () => {
    expect(setPreset(setPreset(form(), 'monthly'), 'custom').unit).toBe('monthly');
    expect(setPreset(form(), 'custom').unit).toBe('weekly');
  });

  it('On date starts a month after the start', () => {
    expect(setEndMode(form(), 'on').until).toBe('2026-12-30');
    expect(setEndMode({ ...form(), startDate: '2027-01-31' }, 'on').until).toBe('2027-02-28');
  });
});

describe('limits', () => {
  it('keeps amounts, the interval and the count in range', () => {
    const f = {
      ...form(),
      preset: 'custom' as const,
      interval: '500',
      endMode: 'after' as const,
      count: '',
      reminders: [{ amount: '5000', unit: 'weeks' as const }],
    };
    expect(toRepeat(f)).toMatchObject({ interval: 99, count: 1 });
    expect(toInput(f, null).reminders).toEqual([{ amount: 999, unit: 'weeks' }]);
    expect(toRepeat({ ...f, count: '1000' })?.count).toBe(999);
  });
});

describe('stored events, attachments and copies', () => {
  it('keeps its own zones and reads nothing as changed', () => {
    const f = formFromEvent(stored(), 'UTC');
    expect([f.zoneStart, f.startTime, f.endTime]).toEqual(['Europe/Paris', 570, 585]);
    expect(toInput(f, [4])).not.toHaveProperty('attachments');
  });

  it('removes on update and copies on a new event', () => {
    const f = formFromEvent(stored(), 'UTC');
    const added = [{ token: 't', name: 'b', size: 2 }];
    expect(toInput({ ...f, stored: [], added }, [4]).attachments).toEqual({
      add: ['t'],
      remove: [4],
    });
    expect(toInput(copyForm(f), null).attachments).toEqual({ copy: [4] });
  });

  it('titles a copy, within the limit', () => {
    expect(copyForm({ ...form(), title: 'Lunch' }).title).toBe('Lunch (copy)');
    expect(copyForm(form()).title).toBe('(No title) (copy)');
    expect(copyForm({ ...form(), title: 'x'.repeat(500) }).title).toHaveLength(500);
  });

  it('notices changes but not surrounding spaces in the title', () => {
    const base = snapshot(form(), null);
    expect(snapshot({ ...form(), title: '  ' }, null)).toBe(base);
    expect(snapshot({ ...form(), location: 'x' }, null)).not.toBe(base);
  });
});

describe('time zones', () => {
  it('lists the system zone first and keeps a stored one that is not offered', () => {
    const list = zoneOptions('Europe/Paris', 'Asia/Kolkata', 'Europe/Paris');
    expect(list.map((z) => z.label)).toEqual([
      'Paris',
      'Seoul',
      'Tokyo',
      'Shanghai',
      'Singapore',
      'Sydney',
      'Fiji',
      'London',
      'New York',
      'Chicago',
      'Los Angeles',
      'UTC',
      'Kolkata',
    ]);
  });

  it('words the "In your time" line', () => {
    expect(yourTimeLine('2026-11-30T06:00', '2026-11-30T07:00')).toBe(
      'In your time: Mon, Nov 30 6:00 AM – 7:00 AM',
    );
    expect(yourTimeLine('2026-11-30T23:00', '2026-12-01T01:00')).toBe(
      'In your time: Mon, Nov 30 11:00 PM – Tue, Dec 1 1:00 AM',
    );
  });
});

describe('the calendar a new event starts in (step 7)', () => {
  const family: Calendar = { ...work, id: 3, name: 'Family' };
  const hide = (c: Calendar): Calendar => ({ ...c, hidden: true });

  it('is Personal while it is visible', () => {
    expect(defaultCalendar([work, personal, family])).toBe(personal);
    expect(defaultCalendar([work, hide(family), personal])).toBe(personal);
  });

  it('is the first visible calendar when Personal is hidden', () => {
    const list = [hide(work), hide(personal), family];
    expect(defaultCalendar(list)).toBe(family);
    expect(defaultCalendar([work, hide(personal), family])).toBe(work);
  });

  it('keeps Personal when every calendar is hidden', () => {
    const list = [hide(work), hide(personal), hide(family)];
    expect(defaultCalendar(list)).toBe(list[1]);
  });

  it('is the first calendar, or the first visible one, when there is no Personal', () => {
    expect(defaultCalendar([work, family])).toBe(work);
    expect(defaultCalendar([hide(work), family])).toBe(family);
    // All hidden and no Personal: still the first one.
    expect(defaultCalendar([hide(work), hide(family)])).toEqual(hide(work));
  });

  it('is nothing when there are no calendars', () => {
    expect(defaultCalendar([])).toBeUndefined();
  });

  it('a new form starts with the notifications of that calendar', () => {
    const hiddenPersonal = hide(personal);
    const chosen = defaultCalendar([hiddenPersonal, work])!;
    expect(newForm('2026-11-30', 'UTC', chosen).reminders).toEqual([{ amount: '1', unit: 'days' }]);
  });
});

describe('default notifications as rows (step 7)', () => {
  it('round trips stored notifications', () => {
    const list = [
      { amount: 10, unit: 'minutes' },
      { amount: 0, unit: 'hours' },
      { amount: 999, unit: 'weeks' },
      { amount: 1, unit: 'days' },
    ] as const;
    expect(reminderRows(list)).toEqual([
      { amount: '10', unit: 'minutes' },
      { amount: '0', unit: 'hours' },
      { amount: '999', unit: 'weeks' },
      { amount: '1', unit: 'days' },
    ]);
    expect(toReminders(reminderRows(list))).toEqual(list);
    expect(toReminders([])).toEqual([]);
  });

  it('turns unreadable, negative and oversized amounts into the limits', () => {
    expect(
      toReminders([
        { amount: '', unit: 'minutes' },
        { amount: 'abc', unit: 'hours' },
        { amount: '-5', unit: 'days' },
        { amount: '1000', unit: 'weeks' },
        { amount: '7.9', unit: 'minutes' },
      ]),
    ).toEqual([
      { amount: 0, unit: 'minutes' },
      { amount: 0, unit: 'hours' },
      { amount: 0, unit: 'days' },
      { amount: 999, unit: 'weeks' },
      { amount: 7, unit: 'minutes' },
    ]);
  });
});
