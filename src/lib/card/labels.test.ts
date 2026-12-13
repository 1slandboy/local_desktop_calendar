import { describe, expect, it } from 'vitest';
import { reminderLine, repeatLine, whenLine, zoneLine } from './labels';

const when = (start: string, end: string, allDay = false) => whenLine({ start, end, allDay });

describe('whenLine', () => {
  it('all day, one day and several', () => {
    expect(when('2026-11-30', '2026-11-30', true)).toBe('Monday, November 30');
    expect(when('2026-11-09', '2026-11-11', true)).toBe('Nov 9 – Nov 11');
  });

  it('timed, within a day and over days', () => {
    expect(when('2026-11-30T09:00', '2026-11-30T10:00')).toBe(
      'Monday, November 30 · 9:00 AM – 10:00 AM',
    );
    expect(when('2026-11-30T22:00', '2026-12-01T06:30')).toBe('Nov 30, 10:00 PM – Dec 1, 6:30 AM');
  });
});

describe('zoneLine', () => {
  const event = {
    allDay: false,
    start: '2026-11-30T09:00',
    end: '2026-11-30T10:00',
    tzStart: 'Europe/London',
    tzEnd: 'Europe/London',
  };

  it('names the entered times and zones when they differ from the system zone', () => {
    expect(zoneLine(event, 'Asia/Seoul')).toBe(
      'Entered as 9:00 AM London – 10:00 AM London; shown in Seoul time',
    );
    expect(zoneLine({ ...event, tzStart: 'Asia/Seoul' }, 'Asia/Seoul')).toBe(
      'Entered as 9:00 AM Seoul – 10:00 AM London; shown in Seoul time',
    );
  });

  it('is empty for the system zone and for all-day events', () => {
    expect(zoneLine(event, 'Europe/London')).toBe('');
    expect(zoneLine({ ...event, allDay: true, tzStart: null, tzEnd: null }, 'UTC')).toBe('');
  });
});

describe('repeatLine', () => {
  const line = (rule: object, start = '2026-11-30T09:00') =>
    repeatLine({
      start,
      repeat: { freq: 'weekly', interval: 1, weekdays: [], until: null, count: null, ...rule },
    });

  it('weekly with its weekdays and an end date', () => {
    expect(line({ weekdays: [1], until: '2026-12-31' })).toBe('Weekly on Mon, until Dec 31');
    expect(line({ interval: 2, weekdays: [1, 3] })).toBe('Every 2 weeks on Mon, Wed');
  });

  it('daily, monthly and yearly', () => {
    expect(line({ freq: 'daily' })).toBe('Daily');
    expect(line({ freq: 'daily', interval: 3, count: 5 })).toBe('Every 3 days, 5 times');
    expect(line({ freq: 'monthly' })).toBe('Monthly on day 30');
    expect(line({ freq: 'yearly', count: 1 })).toBe('Yearly on Nov 30, 1 time');
  });

  it('is empty without a rule', () => {
    expect(repeatLine({ start: '2026-11-30', repeat: null })).toBe('');
  });
});

describe('reminderLine', () => {
  it('lists every notification, singular for one', () => {
    expect(reminderLine([{ amount: 10, unit: 'minutes' }])).toBe('Pop-up: 10 minutes before');
    expect(
      reminderLine([
        { amount: 1, unit: 'days' },
        { amount: 0, unit: 'minutes' },
      ]),
    ).toBe('Pop-up: 1 day before, 0 minutes before');
    expect(reminderLine([])).toBe('');
  });
});

describe('zoneLine when the entered date is not the shown one', () => {
  const event = {
    allDay: false,
    start: '2026-12-01T08:00',
    end: '2026-12-01T09:00',
    tzStart: 'Asia/Seoul',
    tzEnd: 'Asia/Seoul',
  };

  it('names the entered weekday and date', () => {
    expect(
      zoneLine(event, 'America/New_York', { entered: '2026-12-01', shown: '2026-11-30' }),
    ).toBe('Entered as Tue, Dec 1, 8:00 AM Seoul – 9:00 AM Seoul; shown in New York time');
  });

  it("uses the occurrence's entered date, and dates an end on a later day", () => {
    const overnight = { ...event, start: '2026-12-01T23:00', end: '2026-12-02T01:00' };
    expect(
      zoneLine(overnight, 'America/New_York', { entered: '2026-12-08', shown: '2026-12-07' }),
    ).toBe(
      'Entered as Tue, Dec 8, 11:00 PM Seoul – Wed, Dec 9, 1:00 AM Seoul; shown in New York time',
    );
  });

  it('is unchanged when the dates match', () => {
    expect(zoneLine(event, 'Asia/Tokyo', { entered: '2026-12-01', shown: '2026-12-01' })).toBe(
      'Entered as 8:00 AM Seoul – 9:00 AM Seoul; shown in Tokyo time',
    );
  });
});
