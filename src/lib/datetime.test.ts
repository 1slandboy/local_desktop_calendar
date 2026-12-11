import { describe, expect, it } from 'vitest';
import {
  formatDuration,
  isValidKey,
  formatTime,
  fromKey,
  longDate,
  monthGrid,
  timeOptions,
  toKey,
} from './datetime';

describe('datetime', () => {
  it('round-trips date keys', () => {
    expect(toKey(fromKey('2026-11-30'))).toBe('2026-11-30');
    expect(toKey(fromKey('2028-02-29'))).toBe('2028-02-29');
  });

  it('formats long dates', () => {
    expect(longDate('2026-11-30')).toBe('Mon, Nov 30, 2026');
    expect(longDate('')).toBe('');
  });

  it('builds whole weeks that start on Sunday', () => {
    const cells = monthGrid(new Date(2026, 10, 1)); // November 2026 starts on a Sunday
    expect(cells).toHaveLength(35);
    expect(cells[0]).toEqual({ key: '2026-11-01', day: 1, inMonth: true });
    expect(cells.at(-1)?.key).toBe('2026-12-05');
    expect(cells.at(-1)?.inMonth).toBe(false);
  });

  it('adds a leading week of the previous month and handles 6-row months', () => {
    const cells = monthGrid(new Date(2026, 7, 1)); // August 2026: starts Saturday, 31 days
    expect(cells).toHaveLength(42);
    expect(cells[0].key).toBe('2026-07-26');
    expect(cells[0].inMonth).toBe(false);
  });

  it('formats times', () => {
    expect(formatTime(0)).toBe('12:00 AM');
    expect(formatTime(9 * 60)).toBe('9:00 AM');
    expect(formatTime(12 * 60)).toBe('12:00 PM');
    expect(formatTime(19 * 60 + 30)).toBe('7:30 PM');
  });

  it('formats durations', () => {
    expect(formatDuration(15)).toBe('15 min');
    expect(formatDuration(60)).toBe('1 hr');
    expect(formatDuration(90)).toBe('1.5 hr');
  });

  it('lists 96 start times in 15 minute steps', () => {
    const list = timeOptions(9 * 60);
    expect(list).toHaveLength(96);
    expect(list[1].label).toBe('12:15 AM');
  });

  it('shows durations in the end-time list and only later times', () => {
    const list = timeOptions(10 * 60, 9 * 60);
    expect(list[0].label).toBe('9:15 AM (15 min)');
    expect(list.find((o) => o.value === 10 * 60)?.label).toBe('10:00 AM (1 hr)');
    expect(list.some((o) => o.value <= 9 * 60)).toBe(false);
  });

  it('includes a current value that is off the 15 minute grid', () => {
    const list = timeOptions(9 * 60 + 7);
    expect(list.find((o) => o.value === 9 * 60 + 7)?.label).toBe('9:07 AM');
    expect(list).toHaveLength(97);
  });

  it('rejects malformed or impossible date keys instead of returning garbage', () => {
    expect(isValidKey('2026-11-30')).toBe(true);
    expect(isValidKey('')).toBe(false);
    expect(isValidKey('2026-13-01')).toBe(false);
    expect(isValidKey('2026-02-30')).toBe(false);
    expect(Number.isNaN(fromKey('nope').getTime())).toBe(true);
    expect(longDate('nope')).toBe('');
    expect(monthGrid(fromKey('nope'))).toHaveLength(0);
  });

  it('keeps leap days and years below 100 intact', () => {
    expect(isValidKey('2028-02-29')).toBe(true);
    expect(isValidKey('2027-02-29')).toBe(false);
    expect(fromKey('0099-05-01').getFullYear()).toBe(99);
  });
});
