import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import { calendar, quickAdd, resetCalendar, select, startCalendar } from './state.svelte';

let stop: (() => void) | undefined;
const settle = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => resetCalendar());
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.restoreAllMocks();
});

describe('calendar state', () => {
  it('asks for settings and calendars once at startup', async () => {
    const settings = vi.spyOn(api, 'getSettings');
    const calendars = vi.spyOn(api, 'listCalendars');
    stop = startCalendar();
    await settle();
    expect(settings).toHaveBeenCalledTimes(1);
    expect(calendars).toHaveBeenCalledTimes(1);
  });

  it('still loads when a subscription is refused', async () => {
    vi.spyOn(api, 'onSettingsChanged').mockRejectedValue(new Error('no'));
    const list = vi.spyOn(api, 'listOccurrences');
    stop = startCalendar();
    await settle();
    expect(list).toHaveBeenCalled();
    expect(calendar.calendars.length).toBeGreaterThan(0);
  });

  it('asks the core for the zone on every quick add', async () => {
    stop = startCalendar();
    await settle();
    const real = api.listOccurrences;
    vi.spyOn(api, 'listOccurrences').mockImplementation(async (from, to) => ({
      ...(await real(from, to)),
      timeZone: 'Asia/Tokyo',
    }));
    const create = vi.spyOn(api, 'createEvent');
    calendar.draft = 'Call 9am';
    await quickAdd();
    expect(create.mock.calls[0][0].tzStart).toBe('Asia/Tokyo');
  });

  it('loads again on focus when the time zone offset has changed, not otherwise', async () => {
    stop = startCalendar();
    await settle();
    const list = vi.spyOn(api, 'listOccurrences');
    window.dispatchEvent(new Event('focus'));
    expect(list).not.toHaveBeenCalled();
    const offset = new Date().getTimezoneOffset();
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(offset + 60);
    window.dispatchEvent(new Event('focus'));
    expect(list).toHaveBeenCalledTimes(2); // the view and today
  });

  it('does not query again for a selection within the month in Day view', async () => {
    calendar.view = 'day';
    calendar.selected = '2026-11-03';
    select('2026-11-04');
    await settle();
    const list = vi.spyOn(api, 'listOccurrences');
    select('2026-11-20');
    expect(list).not.toHaveBeenCalled();
  });
});
