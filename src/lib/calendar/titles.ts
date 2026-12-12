/** Header texts: the view title (longest form first) and the greeting line. */
import type { View } from '../api';
import { fromKey } from '../datetime';
import { MONTH_NAMES, shortDate, WEEKDAYS } from './dates';
import { weekRange } from './range';

/** The title for the view; later entries are shorter forms for a narrow header. */
export function headerTitles(view: View, selected: string): string[] {
  const d = fromKey(selected);
  const month = MONTH_NAMES[d.getMonth()];
  const short = month.slice(0, 3);
  if (view === 'month') return [`${month} ${d.getFullYear()}`, `${short} ${d.getFullYear()}`];
  if (view === 'day') {
    const weekday = WEEKDAYS[d.getDay()];
    return [
      `${weekday}, ${month} ${d.getDate()}`,
      `${weekday}, ${short} ${d.getDate()}`,
      `${weekday.slice(0, 3)}, ${short} ${d.getDate()}`,
    ];
  }
  const { from, to } = weekRange(selected);
  const part = (key: string) => {
    const x = fromKey(key);
    return `${MONTH_NAMES[x.getMonth()].slice(0, 3)} ${x.getDate()}`;
  };
  return [`${part(from)} – ${part(to)}`];
}

export function greeting(now: Date): string {
  const hour = now.getHours();
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}

/** A narrow header leaves out "Today is" (BUILD_V1.md 4.4). */
export const greetingLine = (hello: string, today: string, narrow = false) =>
  `${hello} · ${narrow ? '' : 'Today is '}${shortDate(today)}`;

/** Milliseconds until the greeting or the date changes next (noon, 18:00 or midnight). */
export function msToNextBoundary(now: Date): number {
  const hour = now.getHours() < 12 ? 12 : now.getHours() < 18 ? 18 : 24;
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour);
  return Math.max(1000, next.getTime() - now.getTime());
}
