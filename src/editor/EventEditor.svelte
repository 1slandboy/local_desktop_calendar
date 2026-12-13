<script lang="ts">
  // The event editor (BUILD_V1.md 4.6). All its state is in lib/editor/state.svelte.ts.
  import { untrack } from 'svelte';
  import { LIMITS, setCalendar } from '../lib/editor/form';
  import { cancel, change, escape, save, type Draft } from '../lib/editor/state.svelte';
  import Checkbox from '../lib/ui/Checkbox.svelte';
  import Dialog from '../lib/ui/Dialog.svelte';
  import Dropdown from '../lib/ui/Dropdown.svelte';
  import Input from '../lib/ui/Input.svelte';
  import ReminderRows from '../lib/ui/ReminderRows.svelte';
  import Textarea from '../lib/ui/Textarea.svelte';
  import Actions from './Actions.svelte';
  import Attachments from './Attachments.svelte';
  import RepeatRows from './RepeatRows.svelte';
  import Swatches from './Swatches.svelte';
  import WhenRows from './WhenRows.svelte';

  let { draft }: { draft: Draft } = $props();
  const uid = $props.id();
  const form = $derived(draft.form);
  const calendars = $derived(
    draft.origin.calendars.map((c) => ({ value: String(c.id), label: c.name, dot: c.color })),
  );
  const calendarColor = $derived(
    draft.origin.calendars.find((c) => c.id === form.calendarId)?.color ?? 'transparent',
  );
  const scroll = untrack(() => draft.scroll);

  function pickCalendar(id: string) {
    const calendar = draft.origin.calendars.find((c) => c.id === Number(id));
    if (calendar) change((f) => setCalendar(f, calendar, draft.origin.eventId === null));
  }

  function reveal(node: HTMLElement) {
    node.scrollIntoView?.({ block: 'nearest' });
  }
</script>

<Dialog
  title={draft.origin.eventId === null ? 'New event' : 'Edit event'}
  onclose={cancel}
  onescape={escape}
  onsubmit={() => void save()}
  busy={draft.busy}
  {scroll}
  onscroll={(top) => (draft.scroll = top)}
>
  {#if draft.origin.series}
    <p class="series">This event repeats. Changes apply to the whole series.</p>
  {/if}

  <div class="field">
    <label class="label" for="{uid}-title">Title</label>
    <Input
      id="{uid}-title"
      placeholder="Add a title"
      maxlength={LIMITS.title}
      style="height: 46px; font-size: 17px; font-weight: 600"
      bind:value={() => form.title, (v) => change((f) => ({ ...f, title: String(v) }))}
    />
  </div>

  <div class="pair">
    <div class="field">
      <span class="label">Calendar</span>
      <Dropdown
        label="Calendar"
        width={170}
        options={calendars}
        value={String(form.calendarId)}
        onchange={pickCalendar}
      />
    </div>
    <div class="field" role="group" aria-label="Event colour">
      <span class="label">Colour</span>
      <Swatches
        value={form.color}
        {calendarColor}
        onchange={(color) => change((f) => ({ ...f, color }))}
      />
    </div>
  </div>

  <label class="all-day">
    <Checkbox bind:checked={() => form.allDay, (allDay) => change((f) => ({ ...f, allDay }))} />
    All day
  </label>

  <WhenRows {draft} />
  <RepeatRows {draft} />

  <div class="field">
    <label class="label" for="{uid}-location">Location</label>
    <Input
      id="{uid}-location"
      placeholder="Add a place or link"
      maxlength={LIMITS.location}
      bind:value={() => form.location, (v) => change((f) => ({ ...f, location: String(v) }))}
    />
  </div>
  <div class="field">
    <label class="label" for="{uid}-description">Description</label>
    <Textarea
      id="{uid}-description"
      placeholder="Add notes"
      rows={3}
      maxlength={LIMITS.description}
      bind:value={() => form.description, (description) => change((f) => ({ ...f, description }))}
    />
  </div>

  <div class="section" role="group" aria-label="Attachments">
    <span class="label">Attachments</span>
    <Attachments {draft} />
  </div>

  <div class="section" role="group" aria-label="Notifications">
    <span class="label">Notifications (pop-up)</span>
    <ReminderRows
      rows={form.reminders}
      onchange={(reminders) => change((f) => ({ ...f, reminders, remindersTouched: true }))}
    />
  </div>

  {#if draft.error}
    {#key draft.error}<div class="error" role="alert" use:reveal>{draft.error}</div>{/key}
  {/if}

  {#snippet footer()}
    <Actions {draft} />
  {/snippet}
</Dialog>

<style>
  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .section {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .label {
    font-size: 12px;
    font-weight: 600;
    color: rgba(var(--ink), 0.8);
  }
  .pair {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 16px;
  }
  .all-day {
    display: flex;
    align-items: center;
    align-self: flex-start;
    gap: 10px;
    min-height: 32px;
    font-size: 14px;
    cursor: pointer;
  }
  .series {
    margin: -6px 0 0;
    font-size: 12.5px;
    color: rgba(var(--ink), 0.8);
  }
  .error {
    /* Scrolled into view with the buttons under it. */
    scroll-margin-bottom: 84px;
    padding: 10px 12px;
    border-radius: 10px;
    background: var(--error-bg);
    border: 1px solid var(--error-border);
    font-size: 13.5px;
  }
</style>
