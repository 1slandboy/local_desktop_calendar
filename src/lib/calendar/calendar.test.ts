import { describe, expect, it } from 'vitest';
import type { Occurrence } from '../api';
import { daysBetween, shortDate, weekStart } from './dates';
import { chipsThatFit } from './fit';
import { timeLabel } from './labels';
import { backupDate, closedMessage, recoveryMessage } from './notices';
import { monthRange, queryRange, shiftSelected, weekRange } from './range';
import { daySpan, piecesByDay, upcoming } from './split';
import { greeting, greetingLine, headerTitles, msToNextBoundary } from './titles';

let id = 0;
const occ = (start: string, end: string, extra: Partial<Occurrence> = {}): Occurrence => ({
  eventId: ++id,
  occurrenceDate: start.slice(0, 10),
  calendarId: 1,
  title: `e${id}`,
  color: '#6ec1ff',
  location: '',
  allDay: start.length === 10,
  start,
  end,
  repeating: false,
  ...extra,
});
const labels = (o: Occurrence, from: string, to: string) =>
  [...piecesByDay([o], from, to).values()].map((l) => timeLabel(l[0]));

describe('dates', () => {
  it('counts days across a month, year and DST change', () => {
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1);
    expect(daysBetween('2026-03-07', '2026-03-09')).toBe(2);
    expect(weekStart('2027-01-01')).toBe('2026-12-27');
    expect(shortDate('2026-11-30')).toBe('Mon, Nov 30');
  });
});

describe('ranges', () => {
  it('covers the whole weeks of a month', () => {
    expect(monthRange('2026-11-30')).toEqual({ from: '2026-11-01', to: '2026-12-05' });
    expect(monthRange('2026-12-31')).toEqual({ from: '2026-11-29', to: '2027-01-02' });
    expect(monthRange('2026-02-01')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
  });
  it('covers a week across a year end', () => {
    expect(weekRange('2026-12-31')).toEqual({ from: '2026-12-27', to: '2027-01-02' });
  });
  it('asks the Day view from the mini month to 90 days ahead', () => {
    const r = queryRange('day', '2026-11-30');
    expect(r).toEqual({ from: '2026-11-01', to: '2027-03-05' });
    expect(daysBetween(r.from, r.to)).toBeLessThan(400);
  });
  it('keeps the Day range for every selection within a month', () => {
    expect(queryRange('day', '2026-11-01')).toEqual(queryRange('day', '2026-11-30'));
  });
  it('steps by day, week or month (landing on the 1st)', () => {
    expect(shiftSelected('day', '2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftSelected('week', '2027-01-03', -1)).toBe('2026-12-27');
    expect(shiftSelected('month', '2027-01-31', 1)).toBe('2027-02-01');
    expect(shiftSelected('month', '2027-01-15', -1)).toBe('2026-12-01');
  });
});

describe('splitting into days', () => {
  it('splits a multi-day timed event over a year end', () => {
    const o = occ('2026-12-31T09:00', '2027-01-02T17:00');
    expect(labels(o, '2026-12-01', '2027-01-31')).toEqual(['9:00 AM →', 'All day', '→ 5:00 PM']);
  });
  it('numbers all-day days from the real start, also when clipped by the range', () => {
    const o = occ('2026-11-29', '2026-12-01');
    expect(labels(o, '2026-11-30', '2026-12-31')).toEqual(['Day 2 of 3', 'Day 3 of 3']);
    expect(labels(occ('2026-11-30', '2026-11-30'), '2026-11-30', '2026-11-30')).toEqual([
      'All day',
    ]);
  });
  it('counts an end at exactly 00:00 as the previous day', () => {
    const o = occ('2026-11-30T22:00', '2026-12-01T00:00');
    expect(daySpan(o)).toEqual({ first: '2026-11-30', last: '2026-11-30' });
    expect(labels(o, '2026-11-01', '2026-12-31')).toEqual(['10:00 PM – 12:00 AM']);
  });
  it('splits an event that crosses midnight', () => {
    const o = occ('2026-11-30T23:30', '2026-12-01T00:30');
    expect(labels(o, '2026-11-01', '2026-12-31')).toEqual(['11:30 PM →', '→ 12:30 AM']);
  });
  it('lists all-day and multi-day first, then by start', () => {
    const late = occ('2026-11-30T15:00', '2026-11-30T16:00', { title: 'late' });
    const early = occ('2026-11-30T09:00', '2026-11-30T10:00', { title: 'early' });
    const multi = occ('2026-11-28T09:00', '2026-11-30T10:00', { title: 'multi' });
    const allDay = occ('2026-11-30', '2026-11-30', { title: 'allDay' });
    const list = piecesByDay([late, multi, early, allDay], '2026-11-30', '2026-11-30');
    expect(list.get('2026-11-30')!.map((p) => p.occ.title)).toEqual([
      'multi',
      'allDay',
      'early',
      'late',
    ]);
  });
  it('looks at most 90 days past the selected day for "Coming up"', () => {
    const list = [
      occ('2027-02-28', '2027-02-28', { title: 'in' }), // 90 days after Nov 30
      occ('2027-03-01', '2027-03-01', { title: 'out' }),
    ];
    expect(upcoming(list, '2026-11-30').map((p) => p.occ.title)).toEqual(['in']);
  });
  it('gives the next four starts after a day', () => {
    const list = [
      occ('2026-11-30', '2026-12-03'),
      occ('2026-12-02T09:00', '2026-12-02T10:00', { title: 'b' }),
      occ('2026-12-01T12:00', '2026-12-01T13:00', { title: 'a' }),
      occ('2026-12-03', '2026-12-03', { title: 'c' }),
      occ('2027-01-01', '2027-01-01', { title: 'd' }),
      occ('2027-01-02', '2027-01-02', { title: 'e' }),
    ];
    expect(upcoming(list, '2026-11-30').map((p) => p.occ.title)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('titles', () => {
  it('has a long and shorter forms', () => {
    expect(headerTitles('month', '2026-11-30')).toEqual(['November 2026', 'Nov 2026']);
    expect(headerTitles('day', '2026-11-30')[0]).toBe('Monday, November 30');
    expect(headerTitles('day', '2026-11-30').at(-1)).toBe('Mon, Nov 30');
    expect(headerTitles('week', '2026-12-31')).toEqual(['Dec 27 – Jan 2']);
  });
  it('drops "Today is" from the greeting in a narrow column', () => {
    expect(greetingLine('Good morning', '2026-11-30')).toBe('Good morning · Today is Mon, Nov 30');
    expect(greetingLine('Good morning', '2026-11-30', true)).toBe('Good morning · Mon, Nov 30');
  });
  it('greets by the hour and knows the next boundary', () => {
    expect(greeting(new Date(2026, 10, 30, 11, 59))).toBe('Good morning');
    expect(greeting(new Date(2026, 10, 30, 12, 0))).toBe('Good afternoon');
    expect(greeting(new Date(2026, 10, 30, 18, 0))).toBe('Good evening');
    expect(msToNextBoundary(new Date(2026, 10, 30, 11, 0))).toBe(3_600_000);
    expect(msToNextBoundary(new Date(2026, 11, 31, 23, 0))).toBe(3_600_000);
  });
});

describe('notices', () => {
  it('reads the date from a backup name', () => {
    expect(backupDate('daily-2026-11-29.db')).toBe('2026-11-29');
    expect(backupDate('pre-migration-20261129-101500-v1.db')).toBe('2026-11-29');
    expect(backupDate('other.db')).toBeNull();
  });
  const restored = (restoredFrom: string | null, restoredAt: string | null) =>
    recoveryMessage({ cause: 'damaged', keptAs: null, restoredFrom, restoredAt });
  it('says the time of the restored backup and what may be missing', () => {
    expect(restored('daily-2026-12-13.db', '2026-12-13T00:05')).toBe(
      'The calendar file was damaged, so the backup from Sun, Dec 13, 2026 at 12:05 AM was restored. ' +
        'Changes made after that time may be missing.',
    );
  });
  it('falls back to the date in the file name, then to "a backup"', () => {
    expect(restored('daily-2026-11-29.db', null)).toBe(
      'The calendar file was damaged, so the backup from Sun, Nov 29, 2026 was restored. ' +
        'Changes made after that date may be missing.',
    );
    expect(restored('other.db', null)).toBe(
      'The calendar file was damaged, so a backup was restored. Changes made after it may be missing.',
    );
  });
  it('says where the old file went, and when it started empty', () => {
    const r = { cause: 'missing' as const, restoredFrom: null, restoredAt: null };
    expect(recoveryMessage({ ...r, keptAs: null })).toBe(
      'The calendar file was missing and there was no good backup, so the calendar started empty.',
    );
    expect(recoveryMessage({ ...r, keptAs: 'calendar.db.damaged-x' })).toContain(
      "kept as calendar.db.damaged-x in the app's data folder.",
    );
  });
  it('is silent when the calendar is open or opening', () => {
    expect(closedMessage({ state: 'opening' })).toBeNull();
    expect(closedMessage({ state: 'ready', recovery: null })).toBeNull();
    expect(closedMessage({ state: 'failed' })).toContain('Nothing was changed');
  });
});

describe('chips that fit a month cell', () => {
  it('shows only whole chips, at most three', () => {
    expect(chipsThatFit(3, 63)).toBe(3);
    expect(chipsThatFit(3, 62)).toBe(2);
    expect(chipsThatFit(9, 500)).toBe(3);
    expect(chipsThatFit(2, 500)).toBe(2);
    expect(chipsThatFit(3, 60, 1)).toBe(3);
    expect(chipsThatFit(4, 32, 1)).toBe(1);
    expect(chipsThatFit(4, 0)).toBe(0);
    expect(chipsThatFit(4, -8)).toBe(0);
  });
});
