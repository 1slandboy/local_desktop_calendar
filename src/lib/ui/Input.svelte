<script lang="ts">
  import type { HTMLInputAttributes } from 'svelte/elements';

  let {
    value = $bindable(''),
    size = 'md',
    label,
    ...rest
  }: {
    value?: string | number;
    size?: 'md' | 'lg';
    /** Accessible name when there is no visible label. */
    label?: string;
  } & Omit<HTMLInputAttributes, 'size'> = $props();
</script>

<input class="input {size}" aria-label={label} bind:value {...rest} />

<style>
  .input {
    width: 100%;
    min-width: 0;
    height: 40px;
    padding: 0 12px;
    border-radius: 10px;
    border: 1px solid rgba(var(--ink), 0.25);
    background: rgba(var(--ink), 0.1);
    color: var(--fg);
    font-size: 14px;
    outline: none; /* the focus state is the field's own border, never an outer ring */
  }
  .lg {
    height: 46px;
    padding: 0 18px;
    border-radius: 23px;
    border-color: rgba(var(--ink), 0.28);
    background: rgba(var(--ink), 0.12);
  }
  .input:focus {
    border-color: rgba(var(--ink), 0.6);
    background: rgba(var(--ink), 0.14);
  }
  .input:disabled {
    opacity: 0.5;
  }
</style>
