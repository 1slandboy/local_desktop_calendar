/** Texts for the data problems the core reports (BUILD_V1.md 4.14). */
import type { DataStatus, Recovery } from '../api';
import { formatTime, isValidKey, longDate } from '../datetime';
import { minutesOf } from './split';

/** The date in a backup's name: daily-YYYY-MM-DD.db or pre-migration-YYYYMMDD-HHMMSS-vN.db. */
export function backupDate(name: string): string | null {
  const m = /^(?:daily|pre-migration)-(\d{4})-?(\d{2})-?(\d{2})/.exec(name);
  const key = m ? `${m[1]}-${m[2]}-${m[3]}` : '';
  return isValidKey(key) ? key : null;
}

/** Which backup was restored, and what that means for the changes made since. */
function restored(from: string, at: string | null): string {
  if (at && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at) && isValidKey(at.slice(0, 10)))
    return `the backup from ${longDate(at.slice(0, 10))} at ${formatTime(minutesOf(at))} was restored. Changes made after that time may be missing.`;
  const date = backupDate(from);
  if (date)
    return `the backup from ${longDate(date)} was restored. Changes made after that date may be missing.`;
  return 'a backup was restored. Changes made after it may be missing.';
}

export function recoveryMessage(r: Recovery): string {
  const problem = `The calendar file was ${r.cause === 'damaged' ? 'damaged' : 'missing'}`;
  const outcome = r.restoredFrom
    ? `${problem}, so ${restored(r.restoredFrom, r.restoredAt)}`
    : `${problem} and there was no good backup, so the calendar started empty.`;
  if (!r.keptAs) return outcome;
  return `${outcome} The old file was kept as ${r.keptAs} in the app's data folder.`;
}

/** Why the calendar is closed, or null when it is open or still opening. */
export function closedMessage(status: DataStatus): string | null {
  if (status.state === 'newerVersion')
    return 'It was saved by a newer version of the app. Nothing was changed. Install the newer version to open it.';
  if (status.state === 'failed')
    return "It could not be read. Nothing was changed. app.log in the app's data folder has the details.";
  return null;
}

export const TRUNCATED_MESSAGE =
  'Too many events to show. Some are hidden, the most recently added first.';
