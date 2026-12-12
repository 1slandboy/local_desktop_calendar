import { describe, expect, it } from 'vitest';
import { oneHour, parseQuickAdd, quickAddInput, quickAddToast } from './quickAdd';

const TODAY = '2026-11-30'; // a Monday
const parse = (text: string, selected = TODAY) => parseQuickAdd(text, selected, TODAY);

describe('quick add', () => {
  it('reads "Dinner Friday 7pm"', () => {
    const q = parse('Dinner Friday 7pm')!;
    expect(q).toEqual({ title: 'Dinner', date: '2026-12-04', time: 19 * 60 });
    expect(quickAddToast(q, false)).toBe('Added "Dinner" · Fri, Dec 4 at 7:00 PM');
  });
  it('understands today, tomorrow, short names and minutes', () => {
    expect(parse('Call today 7:30 am')).toEqual({ title: 'Call', date: TODAY, time: 450 });
    expect(parse('Pay rent tomorrow')).toEqual({
      title: 'Pay rent',
      date: '2026-12-01',
      time: null,
    });
    expect(parse('Gym thu 12am')).toEqual({ title: 'Gym', date: '2026-12-03', time: 0 });
    expect(parse('Lunch 12pm')!.time).toBe(720);
  });
  it('puts an event without a date word on the selected day', () => {
    expect(parse('Dentist', '2027-01-05')!.date).toBe('2027-01-05');
  });
  it("takes today's own weekday name as next week", () => {
    expect(parse('Review monday')!.date).toBe('2026-12-07');
  });
  it('crosses a year end', () => {
    expect(parseQuickAdd('Party friday', '2026-12-31', '2026-12-31')!.date).toBe('2027-01-01');
  });
  it('removes trailing at / on and falls back to "New event"', () => {
    expect(parse('Dinner on Friday at 7pm')!.title).toBe('Dinner');
    expect(parse('tomorrow at 9am')!.title).toBe('New event');
    expect(parse('   ')).toBeNull();
  });
  it('does not read a weekday followed by an apostrophe as a date', () => {
    expect(parse("Friday's report")).toEqual({ title: "Friday's report", date: TODAY, time: null });
    expect(parse('Monday\u2019s notes tue')).toEqual({
      title: 'Monday\u2019s notes',
      date: '2026-12-01',
      time: null,
    });
  });
  it('cleans up commas and a dangling at / on left by the date and time', () => {
    expect(parse('Dinner at 7pm, Friday')).toEqual({
      title: 'Dinner',
      date: '2026-12-04',
      time: 19 * 60,
    });
    expect(parse('Friday, Dinner')!.title).toBe('Dinner');
    expect(parse('Lunch on Friday, with Sam')!.title).toBe('Lunch, with Sam');
    expect(parse('Eggs, milk')!.title).toBe('Eggs, milk');
  });
  it('leaves an impossible time in the title', () => {
    expect(parse('Flight 13pm')).toEqual({ title: 'Flight 13pm', date: TODAY, time: null });
  });
  it('lasts one hour, also past midnight and over a year end', () => {
    expect(oneHour('2026-11-30', 23 * 60 + 30)).toEqual({
      start: '2026-11-30T23:30',
      end: '2026-12-01T00:30',
    });
    expect(oneHour('2026-12-31', 23 * 60).end).toBe('2027-01-01T00:00');
  });
  it('builds the input with the calendar reminders', () => {
    const reminders = [{ amount: 10, unit: 'minutes' as const }];
    expect(quickAddInput(parse('A 9am')!, 2, reminders, 'Europe/Paris')).toEqual({
      calendarId: 2,
      title: 'A',
      reminders,
      allDay: false,
      start: '2026-11-30T09:00',
      end: '2026-11-30T10:00',
      tzStart: 'Europe/Paris',
    });
    expect(quickAddInput(parse('B')!, 2, [], 'UTC')).toMatchObject({
      allDay: true,
      start: TODAY,
      end: TODAY,
    });
  });
  it('says when Personal is hidden', () => {
    expect(quickAddToast(parse('B')!, true)).toBe('Added "B" · Mon, Nov 30 · Personal is hidden');
  });
});
