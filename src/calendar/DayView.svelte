<script lang="ts">
  import { untrack } from 'svelte';
  import { MONTH_NAMES, shortDate, WEEKDAYS } from '../lib/calendar/dates';
  import { ariaOf, plural, timeLabel, titleOf } from '../lib/calendar/labels';
  import { piecesByDay, upcoming } from '../lib/calendar/split';
  import { fromKey, monthGrid } from '../lib/datetime';
  import Icon from '../lib/ui/Icon.svelte';
  import { keepScroll } from './actions';
  import { anchorKey, openCard } from '../lib/card/state.svelte';
  import { calendar, select } from './state.svelte';

  const LIMIT = 200;
  const animate = untrack(() => calendar.motion);
  const date = $derived(fromKey(calendar.selected));
  // A string, so that a selection within the month rebuilds neither the grid nor its pieces.
  const month = $derived(calendar.selected.slice(0, 7));
  const cells = $derived(monthGrid(fromKey(`${month}-01`)));
  const days = $derived(piecesByDay(calendar.occurrences, cells[0].key, cells.at(-1)!.key));
  const pieces = $derived(days.get(calendar.selected) ?? []);
  const next = $derived(upcoming(calendar.occurrences, calendar.selected));
  const names = $derived(new Map(calendar.calendars.map((c) => [c.id, c.name])));
  /** Only the first rows of the list stagger in. */
  const STAGGERED = 20;
  const delay = (i: number) => `${Math.min(i, STAGGERED) * 60}ms`;
</script>

<div class="day" class:view-in={animate}>
  <div class="side">
    <div>
      <div class="weekday">{WEEKDAYS[date.getDay()]}</div>
      <div class="date">{MONTH_NAMES[date.getMonth()]} {date.getDate()}</div>
    </div>
    <div>
      <div class="letters" aria-hidden="true">
        {#each WEEKDAYS as name (name)}<div>{name[0]}</div>{/each}
      </div>
      <div class="mini">
        {#each cells as cell (cell.key)}
          {@const count = days.get(cell.key)?.length ?? 0}
          <button
            type="button"
            class="mc"
            class:outside={!cell.inMonth}
            class:selected={cell.key === calendar.selected}
            class:today={cell.key === calendar.today}
            aria-label="{shortDate(cell.key)}, {plural(count)}"
            aria-pressed={cell.key === calendar.selected}
            onclick={() => select(cell.key)}
          >
            {cell.day}{#if count && cell.inMonth}<span class="has"></span>{/if}
          </button>
        {/each}
      </div>
    </div>
  </div>
  <div class="divider"></div>
  <div class="list" use:keepScroll={`day:${calendar.selected}`}>
    <h2>
      {calendar.selected === calendar.today ? 'Today' : shortDate(calendar.selected)} · {plural(
        pieces.length,
      )}
    </h2>
    {#each pieces.slice(0, LIMIT) as piece, i (`${piece.occ.eventId}@${piece.occ.start}`)}
      <button
        type="button"
        class="ev event"
        class:row-in={animate && i < STAGGERED}
        style:--c={piece.occ.color}
        style:animation-delay={delay(i)}
        aria-label={ariaOf(piece)}
        data-anchor={anchorKey('row', piece.occ)}
        data-anchor-day={piece.day}
        onclick={() => openCard('row', piece)}
      >
        <span class="dot"></span>
        <span class="time">{timeLabel(piece)}</span>
        <span class="what">
          <span class="name">
            <span class="cut">{titleOf(piece)}</span>
            {#if piece.occ.repeating}
              <span class="repeats" role="img" aria-label="Repeats">
                <Icon name="repeat" size={13} stroke={2.2} />
              </span>
            {/if}
          </span>
          {#if piece.occ.location}<span class="place cut">{piece.occ.location}</span>{/if}
        </span>
        <span class="calendar-name cut">{names.get(piece.occ.calendarId) ?? ''}</span>
      </button>
    {/each}
    {#if pieces.length > LIMIT}
      <div class="quiet">+{pieces.length - LIMIT} more</div>
    {/if}
    {#if !pieces.length}
      <div class="empty" class:row-in={animate}>Nothing scheduled. Add something below.</div>
    {/if}
    <h2 class="next">Coming up</h2>
    {#each next as piece, i (`${piece.occ.eventId}@${piece.occ.start}`)}
      <button
        type="button"
        class="ev soon"
        class:row-in={animate && i + pieces.length < STAGGERED}
        style:--c={piece.occ.color}
        style:animation-delay={delay(i + pieces.length)}
        aria-label={ariaOf(piece)}
        data-anchor={anchorKey('soon', piece.occ)}
        data-anchor-day={piece.day}
        onclick={() => openCard('soon', piece)}
      >
        <span class="small-dot"></span>
        <span class="when">{shortDate(piece.day)}</span>
        <span class="soon-name cut">{titleOf(piece)}</span>
        <span class="soon-time">{timeLabel(piece)}</span>
      </button>
    {/each}
    {#if !next.length}
      <div class="quiet">Nothing else on the calendar yet.</div>
    {/if}
  </div>
</div>

<style>
  .day {
    height: 100%;
    display: flex;
    gap: 28px;
  }
  .side {
    flex: none;
    width: 262px;
    min-height: 0;
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .side > * {
    flex: none;
  }
  .weekday {
    font-size: 44px;
    font-weight: 700;
    letter-spacing: -1.6px;
    line-height: 1.05;
  }
  .date {
    margin-top: 2px;
    font-size: 20px;
    font-weight: 500;
    color: rgba(var(--ink), 0.82);
  }
  .letters,
  .mini {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
  }
  .letters {
    margin-bottom: 4px;
    text-align: center;
    font-size: 11px;
    font-weight: 600;
    color: rgba(var(--ink), 0.75);
  }
  .mini {
    row-gap: 2px;
  }
  .mc {
    position: relative;
    width: 34px;
    height: 34px;
    margin: 0 auto;
    padding: 0;
    border: 0;
    border-radius: 17px;
    background: transparent;
    cursor: pointer;
    font-size: 13px;
    font-weight: 500;
    transition:
      box-shadow 0.2s,
      transform 0.15s;
  }
  /* Inside the button: the column scrolls, so a ring outside the edge days would be clipped. */
  .mc:focus-visible {
    outline-offset: -2px;
  }
  .mc:hover {
    box-shadow: inset 0 0 0 1.5px rgba(var(--ink), 0.6);
  }
  .outside {
    color: rgba(var(--ink), 0.5);
  }
  .selected {
    background: rgba(var(--ink), 0.26);
    font-weight: 700;
  }
  .mc.today {
    background: var(--accent);
    color: var(--on-accent);
    font-weight: 700;
  }
  .has {
    position: absolute;
    bottom: 3px;
    left: 50%;
    width: 4px;
    height: 4px;
    margin-left: -2px;
    border-radius: 2px;
    background: rgba(var(--ink), 0.75);
  }
  .today .has {
    background: var(--on-accent);
  }
  .divider {
    flex: none;
    width: 1px;
    background: rgba(var(--ink), 0.18);
  }
  .list {
    flex: 1;
    min-width: 0;
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .list > * {
    flex: none;
  }
  h2 {
    margin: 0;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.7px;
    text-transform: uppercase;
    color: rgba(var(--ink), 0.75);
  }
  .next {
    margin-top: 14px;
  }
  .ev {
    display: flex;
    align-items: center;
    width: 100%;
    border: 0;
    cursor: pointer;
    text-align: left;
    transition:
      transform 0.25s cubic-bezier(0.2, 0.9, 0.25, 1),
      background 0.25s;
  }
  /* Inside the row: the list scrolls, so a ring around it would be clipped. */
  .ev:focus-visible {
    outline-offset: -2px;
  }
  .ev:hover {
    transform: translateY(-2px);
    background: rgba(var(--ink), 0.22);
  }
  .event {
    gap: 14px;
    padding: 13px 16px;
    border-radius: 18px;
    border: 1px solid transparent;
    background: rgba(var(--ink), 0.13);
  }
  .dot {
    flex: none;
    width: 10px;
    height: 10px;
    border-radius: 5px;
    background: var(--c);
  }
  .time {
    flex: none;
    width: 118px;
    font-size: 13px;
    font-weight: 700;
  }
  .what {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .name {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    font-size: 15px;
    font-weight: 600;
  }
  .repeats {
    flex: none;
    display: flex;
  }
  .cut {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .place {
    font-size: 12.5px;
    color: rgba(var(--ink), 0.78);
  }
  .calendar-name {
    flex: none;
    font-size: 12px;
    color: rgba(var(--ink), 0.75);
  }
  .empty {
    padding: 16px;
    border-radius: 18px;
    border: 1px dashed rgba(var(--ink), 0.3);
    font-size: 14px;
    color: rgba(var(--ink), 0.8);
  }
  .soon {
    gap: 12px;
    padding: 11px 14px;
    border-radius: 16px;
    background: rgba(var(--ink), 0.07);
  }
  .small-dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 4px;
    background: var(--c);
  }
  .when {
    flex: none;
    width: 96px;
    font-size: 12.5px;
    color: rgba(var(--ink), 0.8);
  }
  .soon-name {
    flex: 1;
    font-size: 14px;
    font-weight: 500;
  }
  .soon-time {
    flex: none;
    font-size: 12px;
    color: rgba(var(--ink), 0.75);
  }
  .quiet {
    font-size: 13.5px;
    color: rgba(var(--ink), 0.75);
  }
  /* Small window: narrower time and calendar-name columns; the times wrap onto two lines. */
  @container calendar (max-width: 700px) {
    .day {
      gap: 14px;
    }
    .event {
      gap: 8px;
      padding: 11px 10px;
    }
    .time {
      width: 66px;
      font-size: 12px;
    }
    .calendar-name {
      max-width: 54px;
      font-size: 11px;
    }
    .soon {
      gap: 8px;
      padding: 10px;
    }
    .when {
      width: 72px;
      font-size: 12px;
    }
    .soon-time {
      max-width: 62px;
      font-size: 11px;
      text-align: right;
    }
  }
</style>
