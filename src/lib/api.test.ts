import { describe, expect, it } from 'vitest';
import { isDataError, type EventInput } from './api';
import { createMockApi, mockOccurrenceDates } from './mock';

const rule = (
  freq: 'daily' | 'weekly' | 'monthly' | 'yearly',
  extra: { interval?: number; weekdays?: number[]; until?: string; count?: number } = {},
) => ({
  freq,
  interval: extra.interval ?? 1,
  weekdays: extra.weekdays ?? [],
  until: extra.until ?? null,
  count: extra.count ?? null,
});

const timed = (start: string, end: string): EventInput => ({
  calendarId: 1,
  title: 'Item',
  allDay: false,
  start,
  end,
  tzStart: 'UTC',
});

describe('mock repeat expansion (same rules as the core)', () => {
  it('skips months without the 31st and keeps 29 February to leap years', () => {
    expect(mockOccurrenceDates('2026-01-31', rule('monthly'), '2026-01-01', '2026-08-31')).toEqual([
      '2026-01-31',
      '2026-03-31',
      '2026-05-31',
      '2026-07-31',
      '2026-08-31',
    ]);
    expect(
      mockOccurrenceDates('2024-02-29', rule('yearly', { count: 3 }), '2025-01-01', '2040-12-31'),
    ).toEqual(['2028-02-29', '2032-02-29']);
  });

  it('counts weeks from Sunday and puts the start first', () => {
    expect(
      mockOccurrenceDates(
        '2026-12-02',
        rule('weekly', { interval: 2, weekdays: [0, 3, 5], until: '2026-12-27' }),
        '2026-12-01',
        '2027-01-31',
      ),
    ).toEqual(['2026-12-02', '2026-12-04', '2026-12-13', '2026-12-16', '2026-12-18', '2026-12-27']);
    expect(
      mockOccurrenceDates(
        '2026-12-01',
        rule('weekly', { weekdays: [1, 3], count: 3 }),
        '2026-01-01',
        '2026-12-31',
      ),
    ).toEqual(['2026-12-01', '2026-12-02', '2026-12-07']);
  });
});

describe('mock data commands', () => {
  it('creates, lists, deletes one occurrence and clears it when the start changes', async () => {
    const api = createMockApi();
    let changes = 0;
    await api.onEventsChanged(() => changes++);
    const e = await api.createEvent({
      ...timed('2026-12-01T09:00', '2026-12-01T10:00'),
      repeat: { freq: 'daily', count: 3 },
    });
    expect(e.repeat).toEqual(rule('daily', { count: 3 }));
    await api.deleteOccurrence(e.id, '2026-12-02');
    const list = await api.listOccurrences('2026-12-01', '2026-12-31');
    expect(list.occurrences.map((o) => o.start)).toEqual(['2026-12-01T09:00', '2026-12-03T09:00']);
    expect((await api.getEvent(e.id)).deletedOccurrences).toBe(1);
    const kept = await api.updateEvent(e.id, {
      ...timed('2026-12-01T09:00', '2026-12-01T11:00'),
      repeat: { freq: 'daily', count: 3 },
    });
    expect(kept.clearedOccurrences).toBe(0);
    const moved = await api.updateEvent(e.id, {
      ...timed('2026-12-01T08:00', '2026-12-01T11:00'),
      repeat: { freq: 'daily', count: 3 },
    });
    expect(moved.clearedOccurrences).toBe(1);
    expect(changes).toBe(4);
  });

  it('includes multi-day events that start before the range and leaves hidden calendars out', async () => {
    const api = createMockApi();
    await api.createEvent({
      calendarId: 3,
      title: 'Trip',
      allDay: true,
      start: '2026-11-28',
      end: '2026-12-02',
    });
    await api.createEvent(timed('2026-11-30T20:00', '2026-12-01T10:00'));
    const list = await api.listOccurrences('2026-12-01', '2026-12-01');
    expect(list.occurrences.map((o) => [o.start, o.end])).toEqual([
      ['2026-11-28', '2026-12-02'],
      ['2026-11-30T20:00', '2026-12-01T10:00'],
    ]);
    await api.setCalendarHidden(3, true);
    expect((await api.listOccurrences('2026-12-01', '2026-12-01')).occurrences).toHaveLength(1);
  });

  it('rejects with typed errors', async () => {
    const api = createMockApi();
    const bad = await api
      .createEvent(timed('2026-12-01T10:00', '2026-12-01T09:00'))
      .catch((e) => e);
    expect(isDataError(bad) && bad.kind).toBe('invalid');
    const missing = await api.getEvent(42).catch((e) => e);
    expect(isDataError(missing) && missing.kind).toBe('notFound');
  });

  it('keeps settings and calendar defaults', async () => {
    const api = createMockApi();
    expect(await api.getSettings()).toEqual({
      view: 'month',
      selectedDate: null,
      accent: '#0b6fe8',
    });
    const seen: string[] = [];
    await api.onSettingsChanged((s) => seen.push(s.view));
    expect((await api.setSettings({ view: 'week', accent: '#17a673' })).accent).toBe('#17a673');
    expect(seen).toEqual(['week']);
    expect((await api.listCalendars()).map((c) => c.name)).toEqual([
      'Work',
      'Personal',
      'Family',
      'Errand',
    ]);
    await api.setCalendarReminders(2, [{ amount: 1, unit: 'days' }]);
    expect(await api.getCalendarReminders(2)).toEqual([{ amount: 1, unit: 'days' }]);
    expect(await api.dataStatus()).toEqual({ state: 'ready', recovery: null });
  });
});

describe('errors and settings patches', () => {
  it('turns a plain-string rejection (bad arguments) into an invalid DataError', async () => {
    const { toDataError } = await import('./api');
    expect(toDataError('invalid args `input` for command `create_event`')).toEqual({
      kind: 'invalid',
      message: 'invalid args `input` for command `create_event`',
    });
    const typed = { kind: 'notFound', message: 'gone' };
    expect(toDataError(typed)).toBe(typed);
    expect(toDataError(new Error('boom'))).toEqual({ kind: 'internal', message: 'boom' });
  });

  it('a null selectedDate goes back to today; a missing one is kept', async () => {
    const api = createMockApi();
    await api.setSettings({ selectedDate: '2026-12-12' });
    expect((await api.setSettings({ view: 'week' })).selectedDate).toBe('2026-12-12');
    expect((await api.setSettings({ selectedDate: null })).selectedDate).toBeNull();
  });
});
