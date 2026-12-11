<script lang="ts">
  import type { Snippet } from 'svelte';
  import Floating, { type Placement } from './Floating.svelte';

  let {
    anchor,
    open,
    onclose,
    label,
    width = 290,
    placement = 'bottom-end',
    children,
  }: {
    anchor: HTMLElement | undefined;
    open: boolean;
    onclose: () => void;
    label: string;
    width?: number;
    placement?: Placement;
    children: Snippet;
  } = $props();
</script>

<!-- A generic anchored panel (Calendars popover, theme picker). Esc and outside click close it. -->
{#if open && anchor}
  <Floating {anchor} {onclose} {label} role="dialog" {width} {placement} variant="panel">
    {@render children()}
  </Floating>
{/if}
