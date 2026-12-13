import { describe, expect, it } from 'vitest';
import { cardWidth, placeCard, type Rect } from './place';

const widget = { width: 1200, height: 660 };
const card = { width: 440, height: 300 };
const rect = (left: number, top: number, width = 100, height = 20): Rect => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});

describe('cardWidth', () => {
  it('is 440, or the widget less 32', () => {
    expect(cardWidth(1200)).toBe(440);
    expect(cardWidth(400)).toBe(368);
  });
});

describe('placeCard', () => {
  it('goes to the right, tops aligned, for an event in the upper half', () => {
    expect(placeCard(rect(100, 100), card, widget)).toEqual({
      side: 'right',
      left: 210,
      top: 100,
      width: 440,
      maxHeight: 544,
    });
  });

  it('aligns bottoms for an event in the lower half', () => {
    const p = placeCard(rect(100, 500), card, widget);
    expect([p.side, p.top + card.height]).toEqual(['right', 520]);
  });

  it('goes to the left when the right has no room', () => {
    const p = placeCard(rect(800, 100), card, widget);
    expect([p.side, p.left, p.top]).toEqual(['left', 350, 100]);
  });

  it('takes the right when it fits exactly', () => {
    expect(placeCard(rect(634, 100), card, widget).side).toBe('right');
    expect(placeCard(rect(635, 100), card, widget).side).toBe('left');
  });

  it('goes below an upper event and above a lower one when neither side fits', () => {
    const small = { width: 440, height: 200 };
    const below = placeCard(rect(300, 100, 600), small, widget);
    expect([below.side, below.left, below.top]).toEqual(['below', 300, 130]);
    const above = placeCard(rect(300, 500, 600), small, widget);
    expect([above.side, above.top + small.height]).toEqual(['above', 490]);
  });

  it('keeps below or above inside the margin horizontally', () => {
    const narrow = { width: 600, height: 660 };
    expect(placeCard(rect(300, 100, 30), card, narrow).left).toBe(144);
    expect(placeCard(rect(0, 100, 590), card, narrow).left).toBe(16);
  });

  it('slides up or down to use the height before scrolling', () => {
    const tall = { width: 440, height: 500 };
    expect(placeCard(rect(100, 300), tall, widget).top).toBe(144);
    expect(placeCard(rect(100, 340), tall, widget).top).toBe(16);
  });

  it('never exceeds the widget less its margins', () => {
    const p = placeCard(rect(100, 300), { width: 440, height: 2000 }, widget);
    expect([p.top, p.maxHeight]).toEqual([16, 628]);
  });

  it('stays 16 px inside for an event at or beyond an edge', () => {
    expect(placeCard(rect(0, 0), card, widget).top).toBe(16);
    expect(placeCard(rect(0, 650), card, widget).top).toBe(344);
    expect(placeCard(rect(1100, -50), card, widget).top).toBe(16);
  });

  it('never covers the event when to a side', () => {
    for (let x = 0; x <= 1100; x += 50)
      for (let y = 0; y <= 640; y += 40) {
        const a = rect(x, y);
        const p = placeCard(a, card, widget);
        if (p.side === 'right') expect(p.left).toBeGreaterThan(a.right);
        if (p.side === 'left') expect(p.left + p.width).toBeLessThan(a.left);
      }
  });

  it('is centred at the top without an anchor', () => {
    expect(placeCard(null, card, widget)).toEqual({
      side: 'center',
      left: 380,
      top: 16,
      width: 440,
      maxHeight: 628,
    });
  });
});
