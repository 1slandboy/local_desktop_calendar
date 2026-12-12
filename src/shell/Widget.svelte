<script lang="ts">
  // The widget: calendar column | divider | Tasks column (BUILD_V1.md 4.3). The calendar views, footer and the
  // Tasks note arrive in later steps; this is the real frame, header rows, Hide button and resize handles.
  import { api } from '../lib/api';
  import Icon from '../lib/ui/Icon.svelte';
  import IconButton from '../lib/ui/IconButton.svelte';
  import ResizeHandles from './ResizeHandles.svelte';

  let { build = null }: { build?: string | null } = $props();

  const now = new Date();
  const hour = now.getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const today = now.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  const title = now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

  /** Drag any non-interactive part of a header row to move the window. */
  function dragStart(e: PointerEvent) {
    if ((e.target as HTMLElement).closest('button, input, a, [contenteditable]')) return;
    api.startDragging();
  }
</script>

<main class="widget" aria-label="Desktop Glass Calendar">
  <div class="columns">
    <section class="calendar" aria-label="Calendar">
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <header class="head" onpointerdown={dragStart}>
        <div class="titles">
          <div class="greeting">{greeting} · Today is {today}</div>
          <div class="title">{title}</div>
        </div>
      </header>
      <div class="body">Calendar views arrive in step 4.</div>
    </section>

    <div class="divider"></div>

    <aside class="tasks" aria-label="Tasks">
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <header class="head tasks-head" onpointerdown={dragStart}>
        <h2>Tasks</h2>
        <IconButton label="Hide" onclick={() => api.collapse()}>
          <Icon name="minus" size={14} />
        </IconButton>
      </header>
      <div class="note">The Tasks note arrives in step 8.</div>
    </aside>
  </div>
  {#if build}<div class="build" data-build>test build · {build}</div>{/if}
  <ResizeHandles />
</main>

<style>
  /* No border and no inner highlight: the window's rounded shape and Windows' soft shadow are its edge. */
  .widget {
    position: relative;
    box-sizing: border-box;
    width: 100%;
    height: 100%;
    padding: 22px;
    border-radius: var(--window-radius, 8px);
    background: var(--glass);
    color: var(--fg);
    overflow: hidden;
  }
  .build {
    position: absolute;
    left: 12px;
    bottom: 6px;
    font-size: 10px;
    color: rgba(var(--ink), 0.55);
    pointer-events: none;
  }
  .columns {
    display: flex;
    gap: 22px;
    height: 100%;
  }
  .calendar {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .divider {
    flex: none;
    width: 1px;
    background: rgba(var(--ink), 0.18);
  }
  .tasks {
    flex: none;
    width: 310px;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 12px;
    cursor: grab;
  }
  .tasks-head {
    height: 44px;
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
    margin-top: 2px;
    font-size: 26px;
    font-weight: 700;
    letter-spacing: -0.6px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  h2 {
    flex: 1;
    margin: 0;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: -0.4px;
  }
  .body,
  .note {
    flex: 1;
    min-height: 0;
    display: grid;
    place-items: center;
    border-radius: 18px;
    background: rgba(var(--ink), 0.07);
    border: 1px solid rgba(var(--ink), 0.14);
    font-size: 13px;
    color: rgba(var(--ink), 0.7);
  }
</style>
