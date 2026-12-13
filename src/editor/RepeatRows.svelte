<script lang="ts">
  import type { Freq } from '../lib/api';
  import { WEEKDAYS } from '../lib/calendar/dates';
  import {
    clampInt,
    LIMITS,
    setEndMode,
    setPreset,
    shownWeekdays,
    toggleWeekday,
    type EndMode,
    type Preset,
  } from '../lib/editor/form';
  import { change, type Draft } from '../lib/editor/state.svelte';
  import DatePicker from '../lib/ui/DatePicker.svelte';
  import Dropdown from '../lib/ui/Dropdown.svelte';
  import Input from '../lib/ui/Input.svelte';

  let { draft }: { draft: Draft } = $props();
  const form = $derived(draft.form);

  const PRESETS = [
    { value: 'none', label: 'Does not repeat' },
    { value: 'daily', label: 'Daily' },
    { value: 'weekly', label: 'Weekly' },
    { value: 'monthly', label: 'Monthly' },
    { value: 'yearly', label: 'Yearly' },
    { value: 'custom', label: 'Custom…' },
  ];
  const UNITS = [
    { value: 'daily', label: 'day(s)' },
    { value: 'weekly', label: 'week(s)' },
    { value: 'monthly', label: 'month(s)' },
    { value: 'yearly', label: 'year(s)' },
  ];
  const ENDS = [
    { value: 'never', label: 'Never' },
    { value: 'on', label: 'On date' },
    { value: 'after', label: 'After' },
  ];

  /** Keeps what was typed; leaving the field shows what will be saved. */
  function number(name: 'interval' | 'count', value: string, done = false) {
    const next = done ? String(clampInt(value, LIMITS[name])) : value;
    change((f) => ({ ...f, [name]: next }));
  }
</script>

<div class="repeat">
  <div class="line">
    <span class="label">Repeat</span>
    <Dropdown
      label="Repeat"
      width={170}
      options={PRESETS}
      value={form.preset}
      onchange={(v) => change((f) => setPreset(f, v as Preset))}
    />
    {#if form.preset === 'custom'}
      <span class="word">every</span>
      <Input
        type="number"
        min={LIMITS.interval.min}
        max={LIMITS.interval.max}
        label="Repeat every"
        style="width: 64px; flex: none"
        value={form.interval}
        oninput={(e) => number('interval', e.currentTarget.value)}
        onchange={(e) => number('interval', e.currentTarget.value, true)}
      />
      <Dropdown
        label="Repeat unit"
        width={120}
        options={UNITS}
        value={form.unit}
        onchange={(v) => change((f) => ({ ...f, unit: v as Freq }))}
      />
    {/if}
  </div>
  {#if form.preset === 'custom' && form.unit === 'weekly'}
    <div class="days" role="group" aria-label="Repeat on">
      {#each WEEKDAYS as name, i (name)}
        <button
          type="button"
          class="day"
          aria-label={name}
          aria-pressed={shownWeekdays(form).includes(i)}
          onclick={() => change((f) => toggleWeekday(f, i))}
        >
          {name[0]}
        </button>
      {/each}
    </div>
  {/if}
  {#if form.preset !== 'none'}
    <div class="line indent">
      <span class="word">Ends</span>
      <Dropdown
        label="Repeat ends"
        width={130}
        options={ENDS}
        value={form.endMode}
        onchange={(v) => change((f) => setEndMode(f, v as EndMode))}
      />
      {#if form.endMode === 'on'}
        <DatePicker
          label="Repeat until"
          width={190}
          value={form.until}
          onchange={(v) => change((f) => ({ ...f, until: v }))}
        />
      {:else if form.endMode === 'after'}
        <Input
          type="number"
          min={LIMITS.count.min}
          max={LIMITS.count.max}
          label="Number of times"
          style="width: 72px; flex: none"
          value={form.count}
          oninput={(e) => number('count', e.currentTarget.value)}
          onchange={(e) => number('count', e.currentTarget.value, true)}
        />
        <span class="word">times</span>
      {/if}
    </div>
  {/if}
</div>

<style>
  .repeat {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
  }
  .indent {
    padding-left: 66px;
  }
  .label {
    width: 56px;
    font-size: 12px;
    font-weight: 600;
    color: rgba(var(--ink), 0.8);
  }
  .word {
    font-size: 13px;
  }
  .days {
    display: flex;
    gap: 6px;
    padding-left: 66px;
  }
  .day {
    width: 34px;
    height: 34px;
    padding: 0;
    border-radius: 17px;
    border: 1px solid rgba(var(--ink), 0.3);
    background: transparent;
    cursor: pointer;
    font-size: 12px;
    font-weight: 700;
  }
  .day[aria-pressed='true'] {
    background: var(--accent);
    color: var(--on-accent);
  }
</style>
