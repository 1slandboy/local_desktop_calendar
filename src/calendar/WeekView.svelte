<script lang="ts">
  import { untrack } from 'svelte';
  import { addDaysKey, shortDate, WEEKDAYS } from '../lib/calendar/dates';
  import { ariaOf, timeLabel, titleOf } from '../lib/calendar/labels';
  import { weekRange } from '../lib/calendar/range';
  import { isBar, piecesByDay } from '../lib/calendar/split';
  import { fromKey } from '../lib/datetime';
  import Icon from '../lib/ui/Icon.svelte';
  import { keepScroll } from './actions';
  import { anchorKey, openCard } from '../lib/card/state.svelte';
  import { openNew } from '../lib/editor/state.svelte';
  import { calendar, openDay } from './state.svelte';

  const LIMIT = 200;
  const animate = untrack(() => calendar.motion);
  const range = $derived(weekRange(calendar.selected));
  const keys = $derived([0, 1, 2, 3, 4, 5, 6].map((i) => addDaysKey(range.from, i)));
  const days = $derived(piecesByDay(calendar.occurrences, range.from, range.to));
</script>

<div class="week" class:view-in={animate}>
  {#each keys as key (key)}
    {@const pieces = days.get(key) ?? []}
    {@const date = fromKey(key)}
    <div
      class="column"
      class:selected={key === calendar.selected}
      class:today={key === calendar.today}
      data-day={key}
      use:keepScroll={`week:${key}`}
    >
      <button
        type="button"
        class="day"
        aria-label="Open {shortDate(key)}"
        onclick={() => openDay(key)}
      >
        <span class="weekday">{WEEKDAYS[date.getDay()].slice(0, 3)}</span>
        <span class="number">{date.getDate()}</span>
      </button>
      <button
        type="button"
        class="add"
        aria-label="New event on {shortDate(key)}"
        onclick={() => openNew(key)}
      >
        <Icon name="plus" size={12} stroke={2.8} />
      </button>
      {#each pieces.slice(0, LIMIT) as piece, i (`${piece.occ.eventId}@${piece.occ.start}`)}
        <button
          type="button"
          class="card"
          class:bar={isBar(piece)}
          class:row-in={animate && i < 20}
          style:--c={piece.occ.color}
          style:animation-delay="{i * 60}ms"
          aria-label={ariaOf(piece)}
          data-anchor={anchorKey('week', piece.occ)}
          data-anchor-day={piece.day}
          onclick={() => openCard('week', piece)}
        >
          <span class="time">
            {#if !isBar(piece)}<span class="dot"></span>{/if}{timeLabel(piece)}
          </span>
          <span class="name">{titleOf(piece)}</span>
        </button>
      {/each}
      {#if pieces.length > LIMIT}
        <div class="more">+{pieces.length - LIMIT} more</div>
      {/if}
    </div>
  {/each}
</div>

<style>
  .week {
    height: 100%;
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    grid-template-rows: minmax(0, 1fr);
    gap: 8px;
  }
  .column {
    position: relative;
    min-height: 0;
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px;
    border-radius: 18px;
    border: 1px solid transparent;
    background: rgba(var(--ink), 0.06);
  }
  .selected {
    border-color: rgba(var(--ink), 0.25);
    background: rgba(var(--ink), 0.1);
  }
  .column.today {
    border-color: rgba(var(--ink), 0.35);
    background: rgba(var(--ink), 0.16);
  }
  .day {
    flex: none;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    padding: 4px;
    border: 0;
    border-radius: 12px;
    background: transparent;
    cursor: pointer;
    transition:
      background 0.2s,
      transform 0.15s;
  }
  .day:hover {
    background: rgba(var(--ink), 0.15);
  }
  .weekday {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.6px;
    text-transform: uppercase;
    color: rgba(var(--ink), 0.78);
  }
  .number {
    width: 34px;
    height: 34px;
    margin-top: 4px;
    border-radius: 17px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 17px;
    font-weight: 700;
  }
  .today .number {
    background: var(--accent);
    color: var(--on-accent);
  }
  .add {
    position: absolute;
    top: 8px;
    right: 8px;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: 14px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(var(--ink), 0.18);
    cursor: pointer;
    opacity: 0;
    transition:
      opacity 0.15s,
      transform 0.15s;
  }
  .column:hover .add,
  .add:focus-visible {
    opacity: 1;
  }
  .card {
    flex: none;
    width: 100%;
    min-width: 0;
    padding: 8px 10px;
    border: 0;
    border-radius: 12px;
    background: rgba(var(--ink), 0.12);
    cursor: pointer;
    text-align: left;
    transition:
      transform 0.25s cubic-bezier(0.2, 0.9, 0.25, 1),
      background 0.25s;
  }
  /* Inside the card: the column scrolls, so a ring around it would be clipped. */
  .card:focus-visible {
    outline-offset: -2px;
  }
  .card.bar:focus-visible {
    outline-color: var(--event-ink);
  }
  .card:hover {
    transform: translateY(-2px);
    background: rgba(var(--ink), 0.22);
  }
  .bar,
  .bar:hover {
    background: var(--c);
    color: var(--event-ink);
  }
  .time {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    opacity: 0.85;
  }
  .dot {
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 3px;
    background: var(--c);
  }
  .name {
    display: -webkit-box;
    margin-top: 3px;
    font-size: 13px;
    font-weight: 600;
    line-height: 1.3;
    overflow: hidden;
    overflow-wrap: anywhere;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  .more {
    padding: 0 6px;
    font-size: 11px;
    color: rgba(var(--ink), 0.8);
  }
  @container calendar (max-width: 700px) {
    .column {
      padding: 6px 4px;
    }
    .card {
      padding: 7px 5px;
    }
  }
</style>
