/** Which days each view shows, what it asks the core for, and where Prev / Next lead. */
import type { View } from '../api';
import { fromKey, monthGrid, toKey } from '../datetime';
import { addDaysKey, weekStart } from './dates';

export interface DayRange {
  from: string;
  to: string;
}

/** The Day view's "Coming up" looks this many days past the selected day. */
export const LOOK_AHEAD_DAYS = 90;

export function monthRange(selected: string): DayRange {
  const cells = monthGrid(fromKey(selected));
  return { from: cells[0].key, to: cells[cells.length - 1].key };
}

export function weekRange(selected: string): DayRange {
  const from = weekStart(selected);
  return { from, to: addDaysKey(from, 6) };
}

/** The range to query. Day: from the mini month's first cell to 90 days after its last, so that every selection
 * within a month asks for the same days (under 400). `upcoming` applies the 90 days from the selected day. */
export function queryRange(view: View, selected: string): DayRange {
  if (view === 'week') return weekRange(selected);
  const month = monthRange(selected);
  if (view === 'month') return month;
  return { from: month.from, to: addDaysKey(month.to, LOOK_AHEAD_DAYS) };
}

/** Prev (-1) / Next (+1). A month step lands on the 1st, so a 31st never skips a month. */
export function shiftSelected(view: View, selected: string, direction: -1 | 1): string {
  if (view === 'day') return addDaysKey(selected, direction);
  if (view === 'week') return addDaysKey(selected, 7 * direction);
  const d = fromKey(selected);
  return toKey(new Date(d.getFullYear(), d.getMonth() + direction, 1));
}
