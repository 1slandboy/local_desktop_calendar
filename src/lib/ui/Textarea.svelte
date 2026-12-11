<script lang="ts">
  import type { HTMLTextareaAttributes } from 'svelte/elements';

  let {
    value = $bindable(''),
    rows = 3,
    label,
    ...rest
  }: { value?: string; label?: string } & HTMLTextareaAttributes = $props();
</script>

<textarea class="textarea" {rows} aria-label={label} bind:value {...rest}></textarea>

<style>
  .textarea {
    width: 100%;
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid rgba(var(--ink), 0.25);
    background: rgba(var(--ink), 0.1);
    color: var(--fg);
    font-size: 14px;
    line-height: 1.45;
    resize: none;
    outline: none; /* the focus state is the field's own border, never an outer ring */
  }
  .textarea:focus {
    border-color: rgba(var(--ink), 0.6);
    background: rgba(var(--ink), 0.14);
  }
</style>
