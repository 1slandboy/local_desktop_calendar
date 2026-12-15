<script lang="ts">
  // Notification rows: [number] [unit] before [x]. Also for the calendar defaults (step 7).
  import type { ReminderUnit } from '../api';
  import { clampInt, LIMITS, type ReminderRow } from '../editor/form';
  import Dropdown from './Dropdown.svelte';
  import Icon from './Icon.svelte';
  import Input from './Input.svelte';

  let {
    rows,
    onchange,
    compact = false,
  }: {
    rows: ReminderRow[];
    onchange: (rows: ReminderRow[]) => void;
    /** The narrow popover's sizes (60 / 108 px, as in the mockup); the editor uses the roomy ones. */
    compact?: boolean;
  } = $props();

  const UNITS = ['minutes', 'hours', 'days', 'weeks'].map((u) => ({ value: u, label: u }));

  const edit = (i: number, patch: Partial<ReminderRow>) =>
    onchange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
</script>

<div class="reminders" class:compact>
  {#each rows as row, i (i)}
    <div class="row">
      <Input
        type="number"
        min={LIMITS.amount.min}
        max={LIMITS.amount.max}
        label="Notify how many"
        style="width: {compact ? 60 : 72}px; flex: none"
        value={row.amount}
        oninput={(e) => edit(i, { amount: e.currentTarget.value })}
        onchange={(e) =>
          edit(i, { amount: String(clampInt(e.currentTarget.value, LIMITS.amount)) })}
      />
      <Dropdown
        label="Notification unit"
        width={compact ? 108 : 120}
        options={UNITS}
        value={row.unit}
        onchange={(v) => edit(i, { unit: v as ReminderUnit })}
      />
      <span class="before">before</span>
      <button
        type="button"
        class="remove"
        aria-label="Remove notification {i + 1}"
        onclick={() => onchange(rows.filter((_, j) => j !== i))}
      >
        <Icon name="close" size={11} stroke={3} />
      </button>
    </div>
  {/each}
  {#if !rows.length}<div class="none">No notifications.</div>{/if}
  <button
    type="button"
    class="add"
    disabled={rows.length >= LIMITS.reminders}
    onclick={() => onchange([...rows, { amount: '10', unit: 'minutes' }])}
  >
    + Add notification
  </button>
</div>

<style>
  .reminders {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .compact .row {
    gap: 6px;
  }
  .compact .remove {
    width: 30px;
    height: 30px;
    border-radius: 15px;
  }
  .before {
    font-size: 13px;
    color: rgba(var(--ink), 0.85);
  }
  .remove {
    width: 32px;
    height: 32px;
    padding: 0;
    border: 0;
    border-radius: 16px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    cursor: pointer;
  }
  .none {
    font-size: 13px;
    color: rgba(var(--ink), 0.75);
  }
  .add {
    align-self: flex-start;
    height: 32px;
    padding: 0 12px;
    border: 0;
    border-radius: 16px;
    background: rgba(var(--ink), 0.1);
    cursor: pointer;
    font-size: 13px;
    font-weight: 600;
  }
  .remove:hover,
  .add:hover:not(:disabled) {
    background: rgba(var(--ink), 0.26);
  }
  .add:disabled {
    opacity: 0.45;
    cursor: default;
  }
</style>
