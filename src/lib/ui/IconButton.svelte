<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';

  let {
    label,
    size = 36,
    bare = false,
    children,
    ...rest
  }: {
    label: string;
    size?: number;
    /** No resting background (headers inside panels); hover still tints. */
    bare?: boolean;
    children: Snippet;
  } & HTMLButtonAttributes = $props();
</script>

<button
  type="button"
  class="icon-button"
  class:bare
  aria-label={label}
  title={label}
  style:width="{size}px"
  style:height="{size}px"
  style:border-radius="{size / 2}px"
  {...rest}
>
  {@render children()}
</button>

<style>
  .icon-button {
    flex: none;
    border: 0;
    padding: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    color: var(--fg);
    background: rgba(var(--ink), 0.12);
    transition:
      background 0.2s,
      transform 0.15s;
  }
  .bare {
    background: transparent;
  }
  .icon-button:hover:not(:disabled) {
    background: rgba(var(--ink), 0.26);
  }
  .icon-button:disabled {
    opacity: 0.4;
    cursor: default;
  }
</style>
