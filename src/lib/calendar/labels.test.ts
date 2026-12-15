import { describe, expect, it } from 'vitest';
import { defaultsText } from './labels';

describe('defaultsText', () => {
  it('writes short units joined by commas', () => {
    expect(
      defaultsText([
        { amount: 10, unit: 'minutes' },
        { amount: 2, unit: 'hours' },
        { amount: 1, unit: 'days' },
        { amount: 1, unit: 'weeks' },
      ]),
    ).toBe('10 min, 2 h, 1 d, 1 wk');
  });
  it('says Off when there are none', () => {
    expect(defaultsText([])).toBe('Off');
  });
});
