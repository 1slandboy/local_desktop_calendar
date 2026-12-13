<script lang="ts">
  import { LIMITS } from '../lib/editor/form';
  import { attachFiles, change, type Draft } from '../lib/editor/state.svelte';
  import Icon from '../lib/ui/Icon.svelte';

  let { draft }: { draft: Draft } = $props();
  const form = $derived(draft.form);
  const full = $derived(form.stored.length + form.added.length >= LIMITS.files);
</script>

{#snippet chip(name: string, remove: () => void)}
  <span class="chip">
    <span class="name" title={name}>{name}</span>
    <button type="button" class="remove" aria-label="Remove attachment {name}" onclick={remove}>
      <Icon name="close" size={10} stroke={3} />
    </button>
  </span>
{/snippet}

<div class="files">
  {#each form.stored as file (file.id)}
    {@render chip(file.fileName, () =>
      change((f) => ({ ...f, stored: f.stored.filter((a) => a.id !== file.id) })),
    )}
  {/each}
  {#each form.added as file (file.token)}
    {@render chip(file.name, () =>
      change((f) => ({ ...f, added: f.added.filter((a) => a.token !== file.token) })),
    )}
  {/each}
  <button
    type="button"
    class="attach"
    disabled={draft.picking || full}
    onclick={() => void attachFiles()}
  >
    <Icon name="paperclip" size={13} stroke={2.2} />Attach files
  </button>
</div>
{#if draft.skipped.length}
  <div role="status">
    <ul class="skipped" aria-label="Files not attached">
      {#each draft.skipped as file, i (i)}
        <li><strong>{file.name}</strong> was not attached. {file.reason}</li>
      {/each}
    </ul>
  </div>
{/if}

<style>
  .files {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .chip {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 32px;
    padding: 0 4px 0 12px;
    border-radius: 16px;
    background: rgba(var(--ink), 0.12);
    font-size: 13px;
  }
  .name {
    max-width: 180px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .remove {
    width: 26px;
    height: 26px;
    padding: 0;
    border: 0;
    border-radius: 13px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    cursor: pointer;
  }
  .attach {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 12px;
    border: 0;
    border-radius: 16px;
    background: rgba(var(--ink), 0.1);
    cursor: pointer;
    font-size: 13px;
    font-weight: 600;
  }
  .remove:hover,
  .attach:hover:not(:disabled) {
    background: rgba(var(--ink), 0.26);
  }
  .attach:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .skipped {
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 12.5px;
    color: rgba(var(--ink), 0.85);
    overflow-wrap: anywhere;
  }
</style>
