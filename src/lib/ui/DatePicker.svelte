<script lang="ts">
  import {
    addDays,
    addMonths,
    fromKey,
    isValidKey,
    longDate,
    monthGrid,
    monthTitle,
    toKey,
  } from '../datetime';
  import Floating from './Floating.svelte';
  import Icon from './Icon.svelte';

  let {
    value,
    onchange,
    label,
    clearable = false,
    today: todayProp,
    width,
  }: {
    /** 'YYYY-MM-DD', or '' when empty (optional fields). */
    value: string;
    onchange: (value: string) => void;
    label: string;
    clearable?: boolean;
    /** Injectable for tests and the gallery; by default the real date when the picker opens. */
    today?: string;
    width?: number | string;
  } = $props();

  let open = $state(false);
  let trigger = $state<HTMLButtonElement>();
  let panel = $state<HTMLElement>();
  let month = $state(new Date());
  let focusKey = $state('');
  let today = $state(toKey(new Date()));

  const cells = $derived(monthGrid(month));

  function openPicker() {
    // A widget runs for days, so "today" is read when the picker opens, not once at start.
    today = todayProp ?? toKey(new Date());
    const start = isValidKey(value) ? value : today;
    const d = fromKey(start);
    month = new Date(d.getFullYear(), d.getMonth(), 1);
    focusKey = start;
    open = true;
  }

  /** Paging months keeps a keyboard tab stop: same day of month, clamped to the new month. */
  function shiftMonth(n: number) {
    const next = addMonths(month, n);
    const last = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
    const day = Math.min(fromKey(focusKey).getDate(), last);
    month = next;
    focusKey = toKey(new Date(next.getFullYear(), next.getMonth(), day));
  }
  function close() {
    open = false;
  }
  function pick(key: string) {
    onchange(key);
    close();
    trigger?.focus({ preventScroll: true });
  }
  function moveFocus(days: number) {
    const next = addDays(fromKey(focusKey), days);
    focusKey = toKey(next);
    if (next.getMonth() !== month.getMonth() || next.getFullYear() !== month.getFullYear()) {
      month = new Date(next.getFullYear(), next.getMonth(), 1);
    }
    queueMicrotask(() =>
      panel?.querySelector<HTMLElement>(`[data-key="${focusKey}"]`)?.focus({ preventScroll: true }),
    );
  }
  function onGridKey(e: KeyboardEvent) {
    const delta: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
    };
    if (e.key in delta) {
      e.preventDefault();
      moveFocus(delta[e.key]);
    } else if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      shiftMonth(e.key === 'PageUp' ? -1 : 1);
      queueMicrotask(() =>
        panel
          ?.querySelector<HTMLElement>(`[data-key="${focusKey}"]`)
          ?.focus({ preventScroll: true }),
      );
    }
  }
  // Move focus into the panel when it opens.
  $effect(() => {
    if (open && panel) {
      panel.querySelector<HTMLElement>(`[data-key="${focusKey}"]`)?.focus({ preventScroll: true });
    }
  });
</script>

<div
  class="picker"
  style:width={typeof width === 'number' ? `${width}px` : width}
  style:flex={width === undefined ? '1 1 200px' : undefined}
  style:min-width={width === undefined ? '200px' : undefined}
>
  <button
    bind:this={trigger}
    type="button"
    class="trigger"
    aria-haspopup="dialog"
    aria-expanded={open}
    aria-label={label}
    onclick={() => (open ? close() : openPicker())}
  >
    <span class="text">{value ? longDate(value) : 'No date'}</span>
    <span class="icon"><Icon name="calendar" size={15} stroke={2} /></span>
  </button>

  {#if open && trigger}
    <Floating
      anchor={trigger}
      onclose={close}
      label="Choose a date"
      role="dialog"
      width={280}
      variant="picker"
      bind:el={panel}
    >
      <div class="head">
        <div class="title">{monthTitle(month)}</div>
        <button
          type="button"
          class="nav"
          aria-label="Previous month"
          onclick={() => shiftMonth(-1)}
        >
          <Icon name="chevron-left" size={13} stroke={2.6} />
        </button>
        <button type="button" class="nav" aria-label="Next month" onclick={() => shiftMonth(1)}>
          <Icon name="chevron-right" size={13} stroke={2.6} />
        </button>
      </div>
      <div class="weekdays" aria-hidden="true">
        {#each ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as d, i (i)}<div>{d}</div>{/each}
      </div>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="grid" onkeydown={onGridKey}>
        {#each cells as cell (cell.key)}
          <button
            type="button"
            class="day"
            class:selected={cell.key === value}
            class:today={cell.key === today}
            class:outside={!cell.inMonth}
            data-key={cell.key}
            tabindex={cell.key === focusKey ? 0 : -1}
            aria-label={longDate(cell.key)}
            aria-pressed={cell.key === value}
            onclick={() => pick(cell.key)}
          >
            {cell.day}
          </button>
        {/each}
      </div>
      <div class="foot">
        {#if clearable}<button type="button" class="link" onclick={() => pick('')}>
            Clear
          </button>{/if}
        <div class="spacer"></div>
        <button type="button" class="link" onclick={() => pick(today)}>Today</button>
      </div>
    </Floating>
  {/if}
</div>

<style>
  .picker {
    position: relative;
    min-width: 0;
  }
  .trigger {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 40px;
    padding: 0 12px;
    border-radius: 10px;
    border: 1px solid rgba(var(--ink), 0.25);
    background: rgba(var(--ink), 0.1);
    color: var(--fg);
    font-size: 14px;
    text-align: left;
    cursor: pointer;
    transition: background 0.2s;
  }
  .trigger:hover {
    background: rgba(var(--ink), 0.14);
  }
  .trigger:focus-visible,
  .trigger[aria-expanded='true'] {
    outline: none;
    border-color: rgba(var(--ink), 0.6);
    background: rgba(var(--ink), 0.14);
  }
  .text {
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .icon {
    flex: none;
    display: flex;
    opacity: 0.75;
  }
  /* Inside the floating panel (portaled, so :global). */
  .head {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-bottom: 6px;
  }
  .title {
    flex: 1;
    padding-left: 6px;
    font-size: 14px;
    font-weight: 700;
  }
  .nav {
    width: 32px;
    height: 32px;
    border: 0;
    border-radius: 16px;
    background: transparent;
    color: var(--fg);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .nav:hover {
    background: rgba(var(--ink), 0.26);
  }
  .weekdays,
  .grid {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
  }
  .weekdays {
    text-align: center;
    font-size: 11px;
    font-weight: 600;
    color: rgba(var(--ink), 0.7);
    margin-bottom: 2px;
  }
  .grid {
    row-gap: 2px;
  }
  .day {
    width: 34px;
    height: 34px;
    margin: 0 auto;
    padding: 0;
    border: 0;
    border-radius: 17px;
    background: transparent;
    color: var(--fg);
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
  }
  .day:hover {
    background: rgba(var(--ink), 0.12);
  }
  .day.outside {
    opacity: 0.4;
  }
  .day.today {
    font-weight: 700;
    box-shadow: inset 0 0 0 1.5px var(--accent);
  }
  .day.selected {
    font-weight: 700;
    background: var(--accent);
    color: var(--on-accent);
    box-shadow: none;
  }
  .foot {
    display: flex;
    justify-content: space-between;
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px solid rgba(var(--ink), 0.12);
  }
  .spacer {
    flex: 1;
  }
  .link {
    height: 32px;
    padding: 0 12px;
    border: 0;
    border-radius: 16px;
    background: transparent;
    color: var(--fg);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }
  .link:hover {
    background: rgba(var(--ink), 0.12);
  }
</style>
