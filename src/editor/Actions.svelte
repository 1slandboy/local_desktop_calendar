<script lang="ts">
  // The buttons under the form, and the confirm bar that takes their place.
  import {
    askDeleteOccurrence,
    cancel,
    closeEditor,
    duplicate,
    removeEvent,
    removeOccurrence,
    save,
    type Draft,
  } from '../lib/editor/state.svelte';
  import Button from '../lib/ui/Button.svelte';

  let { draft }: { draft: Draft } = $props();

  /** Focus goes to the harmless choice, and the bar is scrolled into view. */
  function focus(node: HTMLElement) {
    node.querySelector<HTMLElement>('[data-safe]')?.focus({ preventScroll: true });
    node.scrollIntoView?.({ block: 'nearest' });
  }
  const dismiss = () => (draft.bar = null);
</script>

{#if draft.bar}
  {#key draft.bar}
    <div class="actions bar" role="group" aria-label="Confirm" use:focus>
      {#if draft.bar === 'discard'}
        <span>Discard changes?</span>
        <Button variant="danger" onclick={closeEditor}>Discard</Button>
        <Button data-safe onclick={dismiss}>Keep editing</Button>
      {:else if draft.bar === 'deleteOccurrence'}
        <span>Your unsaved changes will be lost.</span>
        <Button variant="danger" disabled={draft.busy} onclick={() => void removeOccurrence()}>
          Delete this one
        </Button>
        <Button data-safe onclick={dismiss}>Cancel</Button>
      {:else if draft.bar === 'series'}
        <span>
          {draft.clears === 1
            ? '1 deleted date will come back.'
            : `${draft.clears} deleted dates will come back.`}
        </span>
        <Button variant="primary" disabled={draft.busy} onclick={() => void save(true)}>
          Save anyway
        </Button>
        <Button data-safe onclick={dismiss}>Cancel</Button>
      {:else}
        <span>
          {draft.bar === 'deleteSeries' ? 'Delete the whole series?' : 'Delete this event?'} This cannot
          be undone.
        </span>
        <Button variant="danger" disabled={draft.busy} onclick={() => void removeEvent()}>
          {draft.bar === 'deleteSeries' ? 'Delete series' : 'Delete'}
        </Button>
        <Button data-safe onclick={dismiss}>Cancel</Button>
      {/if}
    </div>
  {/key}
{:else}
  <div class="actions">
    {#if draft.origin.eventId !== null}
      {#if draft.origin.series}
        <Button variant="danger" disabled={draft.busy} onclick={askDeleteOccurrence}>
          Delete this one
        </Button>
        <Button variant="danger" onclick={() => (draft.bar = 'deleteSeries')}>Delete series</Button>
      {:else}
        <Button variant="danger" onclick={() => (draft.bar = 'delete')}>Delete</Button>
      {/if}
      <Button compact onclick={duplicate}>Duplicate</Button>
    {/if}
    <div class="spacer"></div>
    <Button onclick={cancel}>Cancel</Button>
    <Button
      variant="primary"
      title="Save (Ctrl+Enter)"
      disabled={draft.busy}
      onclick={() => void save()}
    >
      Save
    </Button>
  </div>
{/if}

<style>
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding-top: 4px;
  }
  .spacer {
    flex: 1;
  }
  .bar span {
    flex: 1;
    min-width: 180px;
    font-size: 14px;
    font-weight: 600;
  }
</style>
