/** How many whole chips a month cell can show (BUILD_V1.md 4.4). The count of the rest sits beside the day number. */
export const CHIP = 19;
export const CHIP_GAP = 2;
export const MAX_CHIPS = 3;

/** `room`: the height left under the day number row; each chip has the `gap` above it. */
export function chipsThatFit(total: number, room: number, gap = CHIP_GAP): number {
  return Math.max(0, Math.min(total, MAX_CHIPS, Math.floor(room / (CHIP + gap))));
}
