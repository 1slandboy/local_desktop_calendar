<script lang="ts">
  import { untrack } from 'svelte';
  import { shortDate, WEEKDAYS } from '../lib/calendar/dates';
  import { chipsThatFit, MAX_CHIPS } from '../lib/calendar/fit';
  import { ariaOf, plural, titleOf } from '../lib/calendar/labels';
  import { isBar, piecesByDay } from '../lib/calendar/split';
  import { fromKey, monthGrid } from '../lib/datetime';
  import Icon from '../lib/ui/Icon.svelte';
  import { onResize } from './actions';
  import { anchorKey, openCard } from '../lib/card/state.svelte';
  import { openNew } from '../lib/editor/state.svelte';
  import { calendar, openDay } from './state.svelte';

  const animate = untrack(() => calendar.motion);
  // A string, so that a selection within the month rebuilds neither the grid nor its pieces.
  const month = $derived(calendar.selected.slice(0, 7));
  const cells = $derived(monthGrid(fromKey(`${month}-01`)));
  const days = $derived(piecesByDay(calendar.occurrences, cells[0].key, cells.at(-1)!.key));

  let gridHeight = $state(0);
  const rows = $derived(cells.length / 7);
  const rowHeight = $derived((gridHeight - (rows - 1) * 6) / rows);
  /** Rows too low for three chips at the mockup's spacing tighten the padding, gaps and day number. */
  const tight = $derived(gridHeight > 0 && rowHeight < 95);
  /** Height under the day number: the row less its border, top padding and the number. */
  const room = $derived(gridHeight > 0 ? rowHeight - (tight ? 25 : 32) : Infinity);
</script>

<div class="month" class:view-in={animate}>
  <div class="weekdays" aria-hidden="true">
    {#each WEEKDAYS as day (day)}<div>{day.slice(0, 3)}</div>{/each}
  </div>
  <div class="grid" use:onResize={(node) => (gridHeight = node.clientHeight)}>
    {#each cells as cell (cell.key)}
      {@const pieces = days.get(cell.key) ?? []}
      {@const shown = Number.isFinite(room)
        ? chipsThatFit(pieces.length, room, tight ? 1 : 2)
        : Math.min(pieces.length, MAX_CHIPS)}
      <div
        class="cell"
        class:tight
        class:selected={cell.key === calendar.selected}
        class:outside={!cell.inMonth}
        data-day={cell.key}
      >
        <div class="top">
          <button
            type="button"
            class="number"
            class:today={cell.key === calendar.today}
            aria-label="{shortDate(cell.key)}, {plural(pieces.length)}"
            onclick={() => openDay(cell.key)}
          >
            {cell.day}
          </button>
          {#if pieces.length > shown}
            {@const rest = pieces.length - shown}
            <button
              type="button"
              class="more"
              aria-label="{rest} more {rest === 1 ? 'event' : 'events'}"
              onclick={() => openDay(cell.key)}
            >
              {rest > 99 ? '99+' : `+${rest}`}
            </button>
          {/if}
        </div>
        <button
          type="button"
          class="add"
          aria-label="New event on {shortDate(cell.key)}"
          onclick={() => openNew(cell.key)}
        >
          <Icon name="plus" size={11} stroke={2.8} />
        </button>
        {#each pieces.slice(0, shown) as piece (`${piece.occ.eventId}@${piece.occ.start}`)}
          <button
            type="button"
            class="chip"
            class:bar={isBar(piece)}
            style:--c={piece.occ.color}
            aria-label={ariaOf(piece)}
            data-anchor={anchorKey('chip', piece.occ)}
            data-anchor-day={piece.day}
            onclick={() => openCard('chip', piece)}
          >
            {#if !isBar(piece)}<span class="dot"></span>{/if}
            <span class="text">{titleOf(piece)}</span>
          </button>
        {/each}
      </div>
    {/each}
  </div>
</div>

<style>
  .month {
    height: 100%;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .weekdays,
  .grid {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 6px;
  }
  .weekdays {
    padding: 0 9px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.7px;
    text-transform: uppercase;
    color: rgba(var(--ink), 0.78);
  }
  .grid {
    flex: 1;
    min-height: 0;
    grid-auto-rows: minmax(0, 1fr);
  }
  .cell {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    padding: 6px 6px 0;
    border-radius: 14px;
    border: 1px solid transparent;
    background: rgba(var(--ink), 0.07);
  }
  /* Inside each button: a cell clips what reaches past its edge. */
  .cell button:focus-visible {
    outline-offset: -2px;
  }
  .cell .bar:focus-visible {
    outline-color: var(--event-ink);
  }
  .tight {
    gap: 1px;
    padding-top: 3px;
  }
  .top {
    flex: none;
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .selected {
    border-color: rgba(var(--ink), 0.55);
    background: rgba(var(--ink), 0.17);
  }
  .outside {
    opacity: 0.45;
  }
  .number {
    flex: none;
    width: 24px;
    height: 24px;
    margin: -1px 0 1px -1px;
    padding: 0;
    border: 0;
    border-radius: 12px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    cursor: pointer;
    font-size: 12.5px;
    font-weight: 700;
    transition:
      box-shadow 0.2s,
      transform 0.15s;
  }
  .number:hover {
    box-shadow: inset 0 0 0 1.5px rgba(var(--ink), 0.6);
  }
  .tight .number {
    width: 20px;
    height: 20px;
    margin: 0 0 0 -1px;
    border-radius: 10px;
  }
  .today {
    background: var(--accent);
    color: var(--on-accent);
  }
  .add {
    position: absolute;
    top: 4px;
    right: 4px;
    width: 24px;
    height: 24px;
    padding: 0;
    border: 0;
    border-radius: 12px;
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
  .cell:hover .add,
  .add:focus-visible {
    opacity: 1;
  }
  .chip {
    flex: none;
    display: flex;
    align-items: center;
    gap: 5px;
    width: 100%;
    min-width: 0;
    height: 19px;
    padding: 0 6px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    cursor: pointer;
    font-size: 11.5px;
    line-height: 1;
    text-align: left;
    transition: filter 0.2s;
  }
  .chip:hover {
    filter: brightness(1.15);
  }
  .bar {
    background: var(--c);
    color: var(--event-ink);
    font-weight: 600;
  }
  .dot {
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 3px;
    background: var(--c);
  }
  .text {
    flex: 1;
    min-width: 0;
    /* Room for the font's full line (the Japanese serif is 16 px tall at 11.5 px), so descenders are not clipped;
       the negative margins cancel the padding, so the chip does not change. */
    line-height: 15px;
    margin: -1px 0 -2px;
    padding: 1px 0 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .more {
    flex: none;
    height: 20px;
    padding: 0 2px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    cursor: pointer;
    font-size: 11px;
    font-weight: 400;
    line-height: 20px;
    color: rgba(var(--ink), 0.8);
  }
  .more:hover {
    background: rgba(var(--ink), 0.16);
  }
  /* A smaller "+" in small cells, clear of the day number and the "+N" beside it. */
  .tight .add {
    top: 3px;
    right: 3px;
    width: 20px;
    height: 20px;
    border-radius: 10px;
  }
  @container calendar (max-width: 700px) {
    .add {
      top: 3px;
      right: 3px;
      width: 20px;
      height: 20px;
      border-radius: 10px;
    }
  }
</style>
