<script lang="ts">
  // The widget: calendar column | divider | Tasks column (BUILD_V1.md 4.3).
  import CalendarColumn from '../calendar/CalendarColumn.svelte';
  import EventCard from '../card/EventCard.svelte';
  import EventEditor from '../editor/EventEditor.svelte';
  import { summary } from '../lib/card/state.svelte';
  import { editor } from '../lib/editor/state.svelte';
  import { api } from '../lib/api';
  import { flushNoteWithin } from '../lib/note/session';
  import { showToast } from '../lib/ui/toast.svelte';
  import Icon from '../lib/ui/Icon.svelte';
  import IconButton from '../lib/ui/IconButton.svelte';
  import { dragWindow } from './drag';
  import ResizeHandles from './ResizeHandles.svelte';
  import TasksNote from './TasksNote.svelte';

  let { build = null }: { build?: string | null } = $props();

  let hiding = false;
  /** Save the note first (waiting at most 300 ms), then collapse to the pill. A note that could not be saved (or is
   * still being saved) keeps the widget open: collapsing would unmount the editor with the text still in it. */
  async function hide() {
    if (hiding) return; // a second click while the first still waits
    hiding = true;
    try {
      const saved = await flushNoteWithin(300, () =>
        showToast('The note is not saved yet.', 3200, 'error'),
      );
      if (saved) await api.collapse();
    } finally {
      hiding = false;
    }
  }
</script>

<main class="widget" aria-label="Desktop Glass Calendar">
  <div class="columns">
    <section class="calendar" aria-label="Calendar">
      <CalendarColumn />
    </section>

    <div class="divider"></div>

    <aside class="tasks" aria-label="Tasks">
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <header class="head tasks-head" onpointerdown={dragWindow}>
        <h2>Tasks</h2>
        <IconButton label="Hide" data-keeps-card data-keeps-popover onclick={hide}>
          <Icon name="minus" size={14} />
        </IconButton>
      </header>
      <TasksNote />
    </aside>
  </div>
  {#if build}<div class="build" data-build>test build · {build}</div>{/if}
  <ResizeHandles />
  {#if summary.card}
    {#key summary.card}<EventCard card={summary.card} />{/key}
  {/if}
  {#if editor.draft}
    {#key editor.draft}<EventEditor draft={editor.draft} />{/key}
  {/if}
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
    container: calendar / inline-size;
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
  h2 {
    flex: 1;
    margin: 0;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: -0.4px;
  }
</style>
