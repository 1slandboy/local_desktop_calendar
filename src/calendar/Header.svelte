<script lang="ts">
  import type { View } from '../lib/api';
  import { greetingLine, headerTitles } from '../lib/calendar/titles';
  import Icon from '../lib/ui/Icon.svelte';
  import IconButton from '../lib/ui/IconButton.svelte';
  import SegmentedControl from '../lib/ui/SegmentedControl.svelte';
  import { dragWindow } from '../shell/drag';
  import { fitTitle, onResize } from './actions';
  import { summary } from '../lib/card/state.svelte';
  import { editor } from '../lib/editor/state.svelte';
  import CalendarsPopover from './CalendarsPopover.svelte';
  import ThemePopover from './ThemePopover.svelte';
  import {
    calendar,
    closePopover,
    closePopoverIfMoved,
    goToday,
    setView,
    step,
    togglePopover,
    type Popover,
  } from './state.svelte';

  const segments = [
    { value: 'day', label: 'Day' },
    { value: 'week', label: 'Week' },
    { value: 'month', label: 'Month' },
  ];
  /** The same width at which the styles below tighten the controls. */
  let narrow = $state(false);
  const titles = $derived(headerTitles(calendar.view, calendar.selected));

  // The popovers anchor to wrappers around the buttons. Which one is open lives in the calendar state.
  let themeAnchor = $state<HTMLElement>();
  let calendarsAnchor = $state<HTMLElement>();
  const anchors = $derived({ theme: themeAnchor, calendars: calendarsAnchor });

  /** Closes the popover. Focus goes back to its button when it was inside the panel (Esc, Close, Back). */
  function dismiss(which: Popover) {
    // An open drop-down menu inside the panel takes the first Esc or click; the panel stays.
    if (document.querySelector('[data-layer="floating"] [role="listbox"]')) return;
    if (calendar.popover !== which) return;
    const inside = document.activeElement;
    const panel = document.querySelector(`[data-layer="floating"] [role="dialog"]`);
    const focused = !inside || inside === document.body || !!panel?.contains(inside);
    closePopover();
    if (focused) anchors[which]?.querySelector('button')?.focus({ preventScroll: true });
  }

  // A view or date change, and opening the event card or the editor, close the popover.
  $effect(() => {
    void calendar.view;
    void calendar.selected;
    closePopoverIfMoved();
  });
  $effect(() => {
    if ((summary.card || editor.draft) && calendar.popover) closePopover();
  });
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
  <span class="anchor" bind:this={themeAnchor}>
    <IconButton
      label="Theme"
      aria-haspopup="dialog"
      aria-expanded={calendar.popover === 'theme'}
      onclick={() => togglePopover('theme')}
    >
      <Icon name="palette" size={16} stroke={2} />
    </IconButton>
  </span>
  <span class="anchor" bind:this={calendarsAnchor}>
    <IconButton
      label="Calendars"
      aria-haspopup="dialog"
      aria-expanded={calendar.popover === 'calendars'}
      onclick={() => togglePopover('calendars')}
    >
      <Icon name="calendar" size={16} stroke={2.2} />
    </IconButton>
  </span>
</header>

<ThemePopover
  anchor={themeAnchor}
  open={calendar.popover === 'theme'}
  onclose={() => dismiss('theme')}
/>
<CalendarsPopover
  anchor={calendarsAnchor}
  open={calendar.popover === 'calendars'}
  onclose={() => dismiss('calendars')}
/>

<style>
  .head {
    display: flex;
    align-items: center;
    gap: 12px;
    cursor: grab;
  }
  .anchor {
    flex: none;
    display: inline-flex;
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
    /* The padding gives the font's full line room (the Japanese serif is taller than the 32 px line, so the foot of a
       g or y was cut by overflow: hidden); the negative margins cancel it, so nothing moves. */
    margin: -2px 0 -6px;
    padding: 4px 0 6px;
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
