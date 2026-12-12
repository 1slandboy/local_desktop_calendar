<script lang="ts" module>
  export type ThemeName = 'glass' | 'white' | 'black' | 'washi';
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import ToastHost from './ToastHost.svelte';

  let {
    theme = 'glass',
    accent,
    class: className = '',
    toasts = true,
    glass,
    radius,
    children,
  }: {
    theme?: ThemeName;
    accent?: string;
    class?: string;
    /** Render the toast host (turn off for secondary roots such as the gallery toolbar). */
    toasts?: boolean;
    /** "off" draws the opaque tint instead of the native glass (Windows 10, transparency off, backdrop failed). */
    glass?: 'on' | 'off';
    /** CSS radius of the window corners in logical px. */
    radius?: number;
    children: Snippet;
  } = $props();
</script>

<!-- The theme class sits on the app root. Dialogs, floating menus and toasts get their own layers
     above the content so they never stretch or scroll it. -->
<div
  class="theme-root th-{theme} {className}"
  data-theme-root
  data-theme={theme}
  data-glass={glass}
  style:--accent-user={accent}
  style:--window-radius={radius === undefined ? undefined : `${radius}px`}
>
  {@render children()}
  <div class="layer dialog-layer" data-layer="dialog"></div>
  <div class="layer floating-layer" data-layer="floating"></div>
  <div class="layer toast-layer" data-layer="toast">
    {#if toasts}<ToastHost />{/if}
  </div>
</div>

<style>
  .theme-root {
    position: relative;
    width: 100%;
    height: 100%;
    font-family: var(--font);
    color: var(--fg);
  }
  .layer {
    position: absolute;
    inset: 0;
    pointer-events: none;
    overflow: visible;
  }
  .dialog-layer {
    z-index: 40;
  }
  .floating-layer {
    z-index: 60;
  }
  .toast-layer {
    z-index: 80;
  }
  .layer > :global(*) {
    pointer-events: auto;
  }
</style>
