<script lang="ts">
  // The event summary card (BUILD_V1.md 4.7). All its state is in lib/card/state.svelte.ts.
  import { tick, untrack } from 'svelte';
  import { calendar } from '../calendar/state.svelte';
  import { api } from '../lib/api';
  import { reminderLine, repeatLine, whenLine, zoneLine } from '../lib/card/labels';
  import { placeCard, cardWidth, type Rect } from '../lib/card/place';
  import {
    anchorElement,
    closeCard,
    deleteFromCard,
    duplicateCard,
    editCard,
    launch,
    loadCard,
    place,
    summary,
    type Card,
  } from '../lib/card/state.svelte';
  import { editor } from '../lib/editor/state.svelte';
  import IconButton from '../lib/ui/IconButton.svelte';
  import { composing } from '../lib/ui/ime';

  let { card }: { card: Card } = $props();
  const uid = $props.id();

  const occ = $derived(card.occ);
  const event = $derived(card.event);
  const title = $derived(occ.title || '(No title)');
  const zone = $derived(
    event && card.zone
      ? zoneLine(event, card.zone, {
          // A series is entered on the occurrence's own date.
          entered: event.repeat ? occ.occurrenceDate : event.start.slice(0, 10),
          shown: occ.start.slice(0, 10),
        })
      : '',
  );
  const repeat = $derived(event ? repeatLine(event) : '');
  const where = $derived(event ? event.location : occ.location);
  const reminders = $derived(event ? reminderLine(event.reminders) : '');
  const name = $derived(calendar.calendars.find((c) => c.id === occ.calendarId)?.name ?? '');

  let element = $state<HTMLElement>();
  let content = $state<HTMLElement>();

  /** Puts the card beside its event (or at the top centre when the event is not drawn). */
  function position() {
    const widget = element?.parentElement;
    if (!element || !widget) return;
    const bounds = widget.getBoundingClientRect();
    // The widget may be scaled by an entry animation.
    const scale = bounds.width / widget.offsetWidth || 1;
    const b = anchorElement(card)?.getBoundingClientRect();
    const anchor: Rect | null = b
      ? {
          left: (b.left - bounds.left) / scale,
          top: (b.top - bounds.top) / scale,
          right: (b.right - bounds.left) / scale,
          bottom: (b.bottom - bounds.top) / scale,
        }
      : null;
    const size = { width: widget.clientWidth, height: widget.clientHeight };
    // The width decides the height, so it is set before measuring.
    element.style.width = `${cardWidth(size.width)}px`;
    const natural = element.scrollHeight + 2;
    const p = placeCard(anchor, { width: cardWidth(size.width), height: natural }, size);
    element.style.left = `${p.left}px`;
    element.style.top = `${p.top}px`;
    element.style.maxHeight = `${p.maxHeight}px`;
    element.dataset.side = p.side;
  }

  // Placed before the first paint, then again whenever something that decides the place changes.
  $effect(() => {
    if (!element || !content) return;
    const node = element;
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(position);
    };
    untrack(position);
    node.focus({ preventScroll: true });

    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    resize?.observe(content);
    if (node.parentElement) resize?.observe(node.parentElement);
    // The event's button can move, appear or go (a resize, a reload).
    const views = node.parentElement?.querySelector('section[aria-label="Calendar"]');
    const changes = new MutationObserver(schedule);
    if (views) changes.observe(views, { childList: true, subtree: true });

    const onScroll = (e: Event) => {
      const t = e.target;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return;
      if (t instanceof Node && node.contains(t)) return;
      const anchor = anchorElement(card);
      const list = anchor?.closest('.column, .list');
      if (anchor && list) {
        const a = anchor.getBoundingClientRect();
        const l = list.getBoundingClientRect();
        // Scrolled out of sight: nothing left to sit beside.
        if (a.bottom <= l.top || a.top >= l.bottom) return closeCard();
      }
      schedule();
    };
    // A click outside closes the card and still does what was clicked. The Hide button keeps it (4.7).
    const onPointer = (e: PointerEvent) => {
      const t = e.target;
      if (!(t instanceof Element) || node.contains(t) || t.closest('[data-keeps-card]')) return;
      closeCard();
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', schedule);
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      cancelAnimationFrame(frame);
      resize?.disconnect();
      changes.disconnect();
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  });

  // The details: now, and again when Windows' time zone or offset changes (the calendar reloads then).
  $effect(() => {
    void calendar.zoneChanges;
    untrack(() => void loadCard(card));
  });

  // And after every change to the events.
  $effect(() => {
    let stop: (() => void) | undefined;
    let gone = false;
    void api
      .onEventsChanged(() => void loadCard(card))
      .then((unlisten) => {
        if (gone) unlisten();
        else stop = unlisten;
      });
    return () => {
      gone = true;
      stop?.();
    };
  });

  // Gone on a view or date change, and when the editor opens some other way.
  $effect(() => {
    if (card.at !== place() || editor.draft) closeCard();
  });

  async function cancelConfirm() {
    // A delete that is running cannot be called off.
    if (card.busy) return;
    card.confirm = false;
    await tick();
    element?.querySelector<HTMLElement>('[aria-label="Delete event"]')?.focus();
  }

  function onkeydown(e: KeyboardEvent) {
    if (composing(e) || e.defaultPrevented || !element) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (card.confirm) void cancelConfirm();
      else closeCard(true);
    } else if (e.key === 'Tab' && element.contains(document.activeElement)) {
      const list = [...element.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      if (!list.length) return;
      const first = list[0];
      const last = list[list.length - 1];
      const at = document.activeElement;
      if (e.shiftKey && (at === first || at === element)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  /** Focus goes to the harmless choice, and the bar is scrolled into view. */
  function safe(node: HTMLElement) {
    node.querySelector<HTMLElement>('[data-safe]')?.focus({ preventScroll: true });
    node.scrollIntoView?.({ block: 'nearest' });
  }
</script>

<svelte:window {onkeydown} />

{#snippet icon(label: string, paths: string)}
  <svg
    class="row-icon"
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    role="img"
    aria-label={label}
  >
    <path d={paths} />
  </svg>
{/snippet}

{#snippet tool(paths: string, size: number, stroke: number)}
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width={stroke}
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d={paths} />
  </svg>
{/snippet}

<div
  bind:this={element}
  class="summary view-in"
  role="dialog"
  aria-labelledby="{uid}-title"
  tabindex="-1"
>
  <div bind:this={content} class="content">
    <div class="tools">
      <IconButton label="Edit event" title="Edit" size={38} bare onclick={editCard}>
        {@render tool('M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z', 17, 2)}
      </IconButton>
      <IconButton label="Duplicate event" title="Duplicate" size={38} bare onclick={duplicateCard}>
        {@render tool(
          'M11 9h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1',
          17,
          2,
        )}
      </IconButton>
      <IconButton
        label="Delete event"
        title="Delete"
        size={38}
        bare
        disabled={card.busy}
        onclick={() => (card.confirm = true)}
      >
        {@render tool('M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6', 17, 2)}
      </IconButton>
      <IconButton label="Close" size={38} bare onclick={() => closeCard(true)}>
        {@render tool('M6 6l12 12M18 6L6 18', 15, 2.4)}
      </IconButton>
    </div>

    {#if card.confirm}
      <div class="confirm" role="group" aria-label="Confirm" use:safe>
        {#if occ.repeating}
          <span>Delete repeating event</span>
          <button
            type="button"
            class="danger"
            aria-disabled={card.busy}
            onclick={() => void deleteFromCard(true)}
          >
            This event
          </button>
          <button
            type="button"
            class="danger"
            aria-disabled={card.busy}
            onclick={() => void deleteFromCard()}
          >
            All events
          </button>
        {:else}
          <span>Delete this event? This cannot be undone.</span>
          <button
            type="button"
            class="danger"
            aria-disabled={card.busy}
            onclick={() => void deleteFromCard()}
          >
            Delete
          </button>
        {/if}
        <button
          type="button"
          class="keep"
          data-safe
          aria-disabled={card.busy}
          onclick={() => void cancelConfirm()}
        >
          Cancel
        </button>
      </div>
    {/if}

    <div class="details">
      <span class="square" style:background={occ.color}></span>
      <div>
        <div id="{uid}-title" class="summary-title">{title}</div>
        <div class="summary-when">{whenLine(occ)}</div>
        {#if zone}<div class="summary-zone">{zone}</div>{/if}
        {#if repeat}<div class="summary-repeat">{repeat}</div>{/if}
      </div>

      {#if where}
        {@render icon(
          'Location',
          'M12 21s-7-6.1-7-11.5A7 7 0 0 1 19 9.5C19 14.9 12 21 12 21zM12 7a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
        )}
        <div class="text">{where}</div>
      {/if}
      {#if event?.description}
        {@render icon('Description', 'M4 6h16M4 12h16M4 18h10')}
        <div class="text description">{event.description}</div>
      {/if}
      {#if event?.attachments.length}
        {@render icon(
          'Attachments',
          'M21 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l8-8',
        )}
        <div class="files">
          {#each event.attachments as file (file.id)}
            <button
              type="button"
              class="file"
              aria-label="{file.canOpen ? 'Open' : 'Show in folder:'} {file.fileName}"
              title={file.fileName}
              aria-disabled={summary.launching.includes(file.id) ? 'true' : undefined}
              onclick={() => void launch(file.id, file.canOpen)}
            >
              <span class="file-name">{file.fileName}</span>
              {#if !file.canOpen}<span class="folder">Show in folder</span>{/if}
            </button>
          {/each}
        </div>
      {/if}
      {#if reminders}
        {@render icon(
          'Notifications',
          'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0',
        )}
        <div class="text">{reminders}</div>
      {/if}
      {@render icon(
        'Calendar',
        'M6 5h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3zM3 10h18M8 3v4M16 3v4',
      )}
      <div class="text">{name}</div>
    </div>
  </div>
</div>

<style>
  .summary {
    position: absolute;
    z-index: 20;
    box-sizing: border-box;
    left: 16px;
    top: 16px;
    overflow: auto;
    padding: 16px 18px 20px;
    border-radius: 24px;
    /* Solid, like the editor (4.7). */
    background: var(--panel-solid);
    color: var(--fg);
    border: 1px solid rgba(var(--ink), 0.22);
    box-shadow: 0 24px 60px rgba(5, 8, 30, 0.55);
  }
  .content {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .tools {
    display: flex;
    justify-content: flex-end;
    gap: 4px;
    margin: 0 -6px -4px 0;
  }
  .confirm {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 10px 12px;
    border-radius: 14px;
    background: var(--confirm-bg);
    border: 1px solid var(--confirm-border);
  }
  .confirm span {
    flex: 1;
    min-width: 120px;
    font-size: 13.5px;
    font-weight: 600;
  }
  .confirm button {
    height: 34px;
    padding: 0 12px;
    border: 0;
    border-radius: 17px;
    cursor: pointer;
    font-size: 13px;
  }
  .confirm button[aria-disabled='true'] {
    opacity: 0.45;
    cursor: default;
  }
  .confirm .danger {
    background: var(--danger);
    color: var(--on-accent);
    font-weight: 700;
  }
  .confirm .keep {
    background: rgba(var(--ink), 0.12);
    font-weight: 600;
    transition:
      background 0.2s,
      transform 0.15s;
  }
  .confirm .keep:hover {
    background: rgba(var(--ink), 0.26);
  }
  .details {
    display: grid;
    grid-template-columns: 28px minmax(0, 1fr);
    column-gap: 14px;
    row-gap: 12px;
    align-items: start;
  }
  .square {
    width: 16px;
    height: 16px;
    margin: 6px 0 0 4px;
    border-radius: 5px;
  }
  .summary-title {
    font-size: 22px;
    font-weight: 700;
    letter-spacing: -0.4px;
    line-height: 1.25;
    overflow-wrap: anywhere;
  }
  .summary-when {
    margin-top: 4px;
    font-size: 14px;
    color: rgba(var(--ink), 0.88);
  }
  .summary-zone {
    margin-top: 2px;
    font-size: 12.5px;
    color: rgba(var(--ink), 0.75);
  }
  .summary-repeat {
    margin-top: 2px;
    font-size: 13px;
    color: rgba(var(--ink), 0.8);
  }
  .row-icon {
    margin: 1px 0 0 3px;
    opacity: 0.85;
  }
  .text {
    font-size: 14px;
    line-height: 1.45;
    overflow-wrap: anywhere;
  }
  .description {
    white-space: pre-line;
  }
  .files {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    min-width: 0;
  }
  .file {
    display: flex;
    align-items: center;
    gap: 10px;
    max-width: 100%;
    min-height: 30px;
    padding: 4px 12px;
    border: 0;
    border-radius: 15px;
    background: rgba(var(--ink), 0.1);
    cursor: pointer;
    font-size: 13.5px;
    text-align: left;
  }
  .file:hover:not([aria-disabled='true']) {
    background: rgba(var(--ink), 0.26);
  }
  .file[aria-disabled='true'] {
    opacity: 0.45;
    cursor: default;
  }
  .file-name {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .folder {
    flex: none;
    font-size: 11.5px;
    font-weight: 600;
    color: rgba(var(--ink), 0.8);
  }
</style>
