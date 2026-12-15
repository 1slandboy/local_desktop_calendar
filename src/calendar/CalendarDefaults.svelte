<script lang="ts">
  // One calendar's default notifications (BUILD_V1.md 4.8). Saved as they are made, after a short pause, and
  // when the view is left. Defaults apply to new events only.
  import { onDestroy, untrack } from 'svelte';
  import { api, toDataError, type Calendar, type Reminder } from '../lib/api';
  import { reminderRows, toReminders, type ReminderRow } from '../lib/editor/form';
  import Button from '../lib/ui/Button.svelte';
  import Icon from '../lib/ui/Icon.svelte';
  import IconButton from '../lib/ui/IconButton.svelte';
  import ReminderRows from '../lib/ui/ReminderRows.svelte';
  import { focusFirst } from '../lib/ui/panelKeys';
  import { calendar, notify } from './state.svelte';

  let { cal, back }: { cal: Calendar; back: () => void } = $props();

  // The popover keys this view by calendar, so the first values are the ones to keep.
  const id = untrack(() => cal.id);
  let rows = $state<ReminderRow[]>(untrack(() => reminderRows(cal.reminders)));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  /** Counts the edits, so that an older answer never replaces newer typing. */
  let edits = 0;

  const same = (a: Reminder[], b: Reminder[]) => JSON.stringify(a) === JSON.stringify(b);

  /** Saves run one after another, so the core's answers arrive in the order the edits were made. */
  let queue: Promise<void> = Promise.resolve();

  function save() {
    clearTimeout(timer);
    timer = undefined;
    if (!dirty) return queue;
    dirty = false;
    const sent = edits;
    const wanted = toReminders(rows);
    queue = queue.then(async () => {
      try {
        const stored = await api.setCalendarReminders(id, wanted);
        calendar.calendars = calendar.calendars.map((c) =>
          c.id === id ? { ...c, reminders: stored } : c,
        );
        // Show the core's answer, but keep what is being typed unless the core changed it.
        if (sent === edits && !same(stored, toReminders(rows))) rows = reminderRows(stored);
      } catch (e) {
        // Still unsaved: leaving the view tries once more.
        if (sent === edits) dirty = true;
        notify(`Could not save the notifications. ${toDataError(e).message}`, 'error');
      }
    });
    return queue;
  }

  function change(next: ReminderRow[]) {
    rows = next;
    edits++;
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(() => void save(), 400);
  }

  // Leaving the view (back, close, Esc, another popover) saves what is waiting.
  onDestroy(() => void save());
</script>

<div class="defaults" use:focusFirst>
  <div class="head">
    <IconButton label="Back to calendars" size={32} bare onclick={back}>
      <Icon name="chevron-left" size={14} stroke={2.4} />
    </IconButton>
    <span class="dot" style:background={cal.color}></span>
    <h2>{cal.name}</h2>
  </div>
  <div class="title">Default notifications</div>
  <div class="explain">
    New events in this calendar start with these pop-ups. You can still change them per event.
  </div>
  <ReminderRows {rows} onchange={change} compact />
  <div class="test" title="Available with notifications">
    <Button size="sm" disabled title="Available with notifications">Send a test</Button>
  </div>
</div>

<style>
  .defaults {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: -4px 0 2px -6px;
  }
  .dot {
    flex: none;
    width: 10px;
    height: 10px;
    border-radius: 5px;
  }
  h2 {
    margin: 0;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 14px;
    font-weight: 700;
  }
  .title {
    font-size: 13px;
    font-weight: 600;
  }
  .explain {
    margin-bottom: 4px;
    font-size: 12px;
    line-height: 1.4;
    color: rgba(var(--ink), 0.75);
  }
  .test {
    align-self: flex-start;
    margin-top: 4px;
  }
</style>
