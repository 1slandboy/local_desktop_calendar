<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';

  type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';

  let {
    variant = 'secondary',
    size = 'md',
    compact = false,
    children,
    ...rest
  }: {
    variant?: Variant;
    size?: 'sm' | 'md' | 'lg';
    /** Smaller text and padding for secondary actions such as Duplicate. */
    compact?: boolean;
    children: Snippet;
  } & HTMLButtonAttributes = $props();
</script>

<!-- Pill buttons. Anything on the accent or red background has white text. -->
<button type="button" class="btn {variant} {size}" class:compact {...rest}>
  {@render children()}
</button>

<style>
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    border: 0;
    cursor: pointer;
    font-size: 14px;
    font-weight: 600;
    white-space: nowrap;
    color: var(--fg);
    transition:
      background 0.2s,
      filter 0.2s,
      transform 0.15s;
  }
  .sm {
    height: 34px;
    padding: 0 12px;
    border-radius: 17px;
    font-size: 13px;
  }
  .md {
    height: 40px;
    padding: 0 18px;
    border-radius: 20px;
  }
  .lg {
    height: 46px;
    padding: 0 20px;
    border-radius: 23px;
  }
  .primary {
    background: var(--accent);
    color: var(--on-accent);
  }
  .secondary {
    background: rgba(var(--ink), 0.16);
  }
  /* Mockup: editor Cancel/Duplicate are lighter than the footer Add button. */
  .secondary.md {
    padding: 0 16px;
    background: rgba(var(--ink), 0.1);
  }
  .secondary.sm {
    background: rgba(var(--ink), 0.12);
  }
  /* Mockup: editor Save is wider and bolder; a leading icon (New event) has less left padding. */
  .primary.md {
    padding: 0 22px;
    font-weight: 700;
  }
  .lg:has(> :global(svg:first-child)) {
    padding: 0 18px 0 14px;
  }
  .btn.compact {
    padding: 0 14px;
    font-size: 13.5px;
  }
  .secondary:hover:not(:disabled) {
    background: rgba(var(--ink), 0.26);
  }
  .danger {
    background: var(--danger);
    color: var(--on-accent);
    font-weight: 700;
  }
  .ghost {
    background: transparent;
  }
  .ghost:hover:not(:disabled) {
    background: rgba(var(--ink), 0.12);
  }
  .primary:hover:not(:disabled),
  .danger:hover:not(:disabled) {
    filter: brightness(1.1);
  }
  .btn:disabled {
    opacity: 0.45;
    cursor: default;
  }
</style>
