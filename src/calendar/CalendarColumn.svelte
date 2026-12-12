<script lang="ts">
  // The calendar column: header, notices, the current view and the footer (BUILD_V1.md 4.3, 4.4).
  import { closedMessage } from '../lib/calendar/notices';
  import DayView from './DayView.svelte';
  import Footer from './Footer.svelte';
  import Header from './Header.svelte';
  import MonthView from './MonthView.svelte';
  import Notices from './Notices.svelte';
  import { calendar } from './state.svelte';
  import WeekView from './WeekView.svelte';

  // A widget that has just been (re)opened draws without entry animations: the core fades the whole window.
  calendar.motion = false;

  const closed = $derived(closedMessage(calendar.status));
</script>

<Header />
<Notices />
<div class="body">
  {#if closed}
    <div class="closed" role="alert">
      <strong>The calendar was not opened</strong>
      <p>{closed}</p>
    </div>
  {:else if calendar.view === 'month'}
    <MonthView />
  {:else if calendar.view === 'week'}
    <WeekView />
  {:else}
    <DayView />
  {/if}
</div>
<Footer />

<style>
  .body {
    flex: 1;
    min-height: 0;
  }
  .closed {
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 24px;
    text-align: center;
    border-radius: 18px;
    background: rgba(var(--ink), 0.07);
    border: 1px solid rgba(var(--ink), 0.14);
  }
  strong {
    font-size: 17px;
  }
  p {
    max-width: 420px;
    margin: 8px 0 0;
    font-size: 13.5px;
    line-height: 1.45;
    color: rgba(var(--ink), 0.8);
  }
</style>
