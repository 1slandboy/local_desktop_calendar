<script lang="ts">
  import type { View } from '../lib/api';
  import { greetingLine, headerTitles } from '../lib/calendar/titles';
  import Icon from '../lib/ui/Icon.svelte';
  import IconButton from '../lib/ui/IconButton.svelte';
  import SegmentedControl from '../lib/ui/SegmentedControl.svelte';
  import { dragWindow } from '../shell/drag';
  import { fitTitle, onResize } from './actions';
  import { calendar, comingLater, goToday, setView, step } from './state.svelte';

  const segments = [
    { value: 'day', label: 'Day' },
    { value: 'week', label: 'Week' },
    { value: 'month', label: 'Month' },
  ];
  /** The same width at which the styles below tighten the controls. */
  let narrow = $state(false);
  const titles = $derived(headerTitles(calendar.view, calendar.selected));
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<header
  class="head"
  onpointerdown={dragWindow}
  use:onResize={(node) => (narrow = node.clientWidth <= 700)}
>
  <div class="titles">
    <div class="greeting">{greetingLine(calendar.hello, calendar.today, narrow)}</div>
    <!-- svelte-ignore a11y_missing_content -->
    <h1 class="title" use:fitTitle={titles}></h1>
  </div>
  <div class="nav">
    <IconButton label="Previous" onclick={() => step(-1)}>
      <Icon name="chevron-left" size={14} />
    </IconButton>
    <button type="button" class="today" onclick={goToday}>Today</button>
    <IconButton label="Next" onclick={() => step(1)}>
      <Icon name="chevron-right" size={14} />
    </IconButton>
  </div>
  <SegmentedControl
    label="Calendar view"
    {segments}
    value={calendar.view}
    onchange={(v) => setView(v as View)}
  />
  <IconButton label="Theme" onclick={comingLater}>
    <Icon name="palette" size={16} stroke={2} />
  </IconButton>
  <IconButton label="Calendars" onclick={comingLater}>
    <Icon name="calendar" size={16} stroke={2.2} />
  </IconButton>
</header>

<style>
  .head {
    display: flex;
    align-items: center;
    gap: 12px;
    cursor: grab;
  }
  .titles {
    flex: 1;
    min-width: 0;
  }
  .greeting {
    font-size: 13px;
    color: rgba(var(--ink), 0.8);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .title {
    margin: 2px 0 0;
    font-size: 26px;
    font-weight: 700;
    line-height: 32px;
    letter-spacing: -0.6px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .nav {
    flex: none;
    display: flex;
    gap: 6px;
  }
  .today {
    height: 36px;
    padding: 0 14px;
    border: 0;
    border-radius: 18px;
    background: rgba(var(--ink), 0.12);
    cursor: pointer;
    font-size: 13px;
    font-weight: 600;
    transition:
      background 0.2s,
      transform 0.15s;
  }
  .today:hover {
    background: rgba(var(--ink), 0.26);
  }
  /* Small window: tighter controls leave room for the title. */
  @container calendar (max-width: 700px) {
    .head {
      gap: 6px;
    }
    .nav {
      gap: 4px;
    }
    .today {
      padding: 0 8px;
    }
    .head :global(.segmented) {
      --segment-width: 54px;
    }
    /* The whole line, "Good afternoon · Wed, Sep 30", has to fit. */
    .greeting {
      font-size: 12px;
    }
  }
</style>
