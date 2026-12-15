<script lang="ts">
  // The Calendars popover (BUILD_V1.md 4.8): the list, and one calendar's default notifications.
  import { defaultsText } from '../lib/calendar/labels';
  import Checkbox from '../lib/ui/Checkbox.svelte';
  import Icon from '../lib/ui/Icon.svelte';
  import IconButton from '../lib/ui/IconButton.svelte';
  import Popover from '../lib/ui/Popover.svelte';
  import { focusFirst, trapTab } from '../lib/ui/panelKeys';
  import CalendarDefaults from './CalendarDefaults.svelte';
  import { calendar, setCalendarHidden } from './state.svelte';

  let {
    anchor,
    open,
    onclose,
  }: { anchor: HTMLElement | undefined; open: boolean; onclose: () => void } = $props();

  const chosen = $derived(calendar.calendars.find((c) => c.id === calendar.defaultsFor));
  // The calendar went away while its defaults were shown: back to the list.
  $effect(() => {
    if (calendar.defaultsFor !== null && !chosen) calendar.defaultsFor = null;
  });
</script>

<Popover {anchor} {open} {onclose} label="Calendars" width={290}>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="panel" onkeydown={trapTab}>
    {#if chosen}
      {#key chosen.id}
        <CalendarDefaults cal={chosen} back={() => (calendar.defaultsFor = null)} />
      {/key}
    {:else}
      <div class="list" use:focusFirst>
        <div class="head">
          <h2>My calendars</h2>
          <IconButton label="Close calendars" size={30} bare onclick={onclose}>
            <Icon name="close" size={12} stroke={2.6} />
          </IconButton>
        </div>
        {#each calendar.calendars as c (c.id)}
          <div class="row">
            <label class="name">
              <Checkbox
                color={c.color}
                label="Show {c.name}"
                checked={!c.hidden}
                onchange={(e) => setCalendarHidden(c.id, !e.currentTarget.checked)}
              />
              <span class="text">{c.name}</span>
            </label>
            <span class="defaults" title={defaultsText(c.reminders)}>
              {defaultsText(c.reminders)}
            </span>
            <IconButton
              label="Default notifications for {c.name}"
              size={32}
              bare
              onclick={() => (calendar.defaultsFor = c.id)}
            >
              <Icon name="bell" size={15} stroke={2} />
            </IconButton>
          </div>
        {/each}
        <div class="saved"><span class="dot"></span>Saved on this PC</div>
      </div>
    {/if}
  </div>
</Popover>

<style>
  .panel,
  .list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 4px;
  }
  h2 {
    margin: 0;
    font-size: 14px;
    font-weight: 700;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .name {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 36px;
    padding: 0 6px;
    border-radius: 10px;
    cursor: pointer;
    font-size: 14px;
  }
  .text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .defaults {
    flex: none;
    max-width: 90px;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: 11.5px;
    color: rgba(var(--ink), 0.72);
    white-space: nowrap;
  }
  .saved {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 6px;
    padding-top: 10px;
    border-top: 1px solid rgba(var(--ink), 0.14);
    font-size: 12.5px;
    color: rgba(var(--ink), 0.85);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 4px;
    background: var(--ok);
  }
</style>
