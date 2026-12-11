<script lang="ts">
  import type { HTMLInputAttributes } from 'svelte/elements';

  let {
    checked = $bindable(false),
    color,
    label,
    ...rest
  }: {
    checked?: boolean;
    /** Fill colour when checked (a calendar colour); defaults to the accent. */
    color?: string;
    label?: string;
  } & Omit<HTMLInputAttributes, 'type'> = $props();
</script>

<input
  type="checkbox"
  class="check"
  aria-label={label}
  style:--c={color ?? 'var(--accent)'}
  bind:checked
  {...rest}
/>

<style>
  .check {
    appearance: none;
    -webkit-appearance: none;
    flex: none;
    width: 18px;
    height: 18px;
    margin: 0;
    border-radius: 5px;
    border: 1.6px solid rgba(var(--ink), 0.55);
    background: transparent;
    display: grid;
    place-content: center;
    cursor: pointer;
    transition:
      background 0.15s,
      border-color 0.15s;
  }
  .check:checked {
    background: var(--c);
    border-color: transparent;
  }
  .check:checked::after {
    content: '';
    width: 9px;
    height: 5px;
    margin-top: -2px;
    border: 2.2px solid var(--on-accent);
    border-top: 0;
    border-right: 0;
    transform: rotate(-45deg);
  }
  .check:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
