<script lang="ts">
  // Starts / Ends: date, time, time zone, and what that is in the PC's zone.
  import { untrack } from 'svelte';
  import { setStartDate, setStartTime, yourTimeLine, zoneOptions } from '../lib/editor/form';
  import { change, refreshYourTime, type Draft } from '../lib/editor/state.svelte';
  import DatePicker from '../lib/ui/DatePicker.svelte';
  import Dropdown from '../lib/ui/Dropdown.svelte';
  import TimeList from '../lib/ui/TimeList.svelte';

  let { draft }: { draft: Draft } = $props();
  const form = $derived(draft.form);
  const zones = $derived(zoneOptions(draft.origin.zone, form.zoneStart, form.zoneEnd));
  /** The end list shows durations only when both times are on the same day and clock. */
  const after = $derived(
    form.startDate === form.endDate && form.zoneStart === form.zoneEnd ? form.startTime : undefined,
  );

  // A string, so that typing elsewhere does not ask the core again.
  const when = $derived(
    JSON.stringify([
      form.allDay,
      form.startDate,
      form.startTime,
      form.endDate,
      form.endTime,
      form.zoneStart,
      form.zoneEnd,
    ]),
  );
  $effect(() => {
    void when;
    untrack(() => void refreshYourTime(draft));
  });
</script>

<div class="when">
  <span class="label">Starts</span>
  <DatePicker
    label="Start date"
    width="100%"
    value={form.startDate}
    onchange={(v) => change((f) => setStartDate(f, v))}
  />
  {#if !form.allDay}
    <TimeList
      label="Start time"
      width="100%"
      value={form.startTime}
      onchange={(v) => change((f) => setStartTime(f, v))}
    />
    <Dropdown
      label="Start time zone"
      width="100%"
      options={zones}
      value={form.zoneStart}
      onchange={(v) => change((f) => ({ ...f, zoneStart: v }))}
    />
  {:else}
    <div></div>
    <div></div>
  {/if}
  <span class="label">Ends</span>
  <DatePicker
    label="End date"
    width="100%"
    value={form.endDate}
    onchange={(v) => change((f) => ({ ...f, endDate: v }))}
  />
  {#if !form.allDay}
    <TimeList
      label="End time"
      width="100%"
      {after}
      value={form.endTime}
      onchange={(v) => change((f) => ({ ...f, endTime: v }))}
    />
    <Dropdown
      label="End time zone"
      width="100%"
      options={zones}
      value={form.zoneEnd}
      onchange={(v) => change((f) => ({ ...f, zoneEnd: v }))}
    />
  {:else}
    <div></div>
    <div></div>
  {/if}
</div>
{#if !form.allDay && draft.yourTime?.yourStart && draft.yourTime.yourEnd}
  <div class="here">{yourTimeLine(draft.yourTime.yourStart, draft.yourTime.yourEnd)}</div>
{/if}

<style>
  .when {
    display: grid;
    grid-template-columns: 56px minmax(0, 1.15fr) minmax(0, 1.13fr) minmax(0, 0.82fr);
    gap: 8px;
    align-items: center;
  }
  /* A little less padding, so that dates, durations and zone names fit. */
  .when :global(.trigger) {
    padding: 0 10px;
  }
  .label {
    font-size: 12px;
    font-weight: 600;
    color: rgba(var(--ink), 0.8);
  }
  .here {
    margin-top: -6px;
    font-size: 12.5px;
    color: rgba(var(--ink), 0.8);
  }
</style>
