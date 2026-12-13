/** Where the summary card goes (BUILD_V1.md 4.7). Pure; all values are px inside the widget. */

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Placement {
  side: 'right' | 'left' | 'below' | 'above' | 'center';
  left: number;
  top: number;
  width: number;
  maxHeight: number;
}

/** Kept free around the card, and between the card and its event. */
export const MARGIN = 16;
const GAP = 10;

export const cardWidth = (widget: number) => Math.min(440, widget - 2 * MARGIN);

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** `card.height` is the natural height. `anchor` null: no event to sit beside. */
export function placeCard(anchor: Rect | null, card: Size, widget: Size): Placement {
  const width = cardWidth(widget.width);
  const maxHeight = widget.height - 2 * MARGIN;
  const height = Math.min(card.height, maxHeight);
  // Slides along the widget's height when the wanted edge does not leave room.
  const fit = (top: number) => clamp(top, MARGIN, widget.height - MARGIN - height);
  const at = (side: Placement['side'], left: number, top: number): Placement => ({
    side,
    left,
    top: fit(top),
    width,
    maxHeight: widget.height - MARGIN - fit(top),
  });

  if (!anchor) return at('center', (widget.width - width) / 2, MARGIN);

  const upper = (anchor.top + anchor.bottom) / 2 < widget.height / 2;
  const beside = upper ? anchor.top : anchor.bottom - height;
  if (anchor.right + GAP + width <= widget.width - MARGIN)
    return at('right', anchor.right + GAP, beside);
  if (anchor.left - GAP - width >= MARGIN) return at('left', anchor.left - GAP - width, beside);

  const left = clamp(anchor.left, MARGIN, widget.width - MARGIN - width);
  // The half with more room: below an upper event, above a lower one.
  return upper
    ? at('below', left, anchor.bottom + GAP)
    : at('above', left, anchor.top - GAP - height);
}
