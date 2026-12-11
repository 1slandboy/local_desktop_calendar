<script lang="ts">
  import { SegmentedControl, ThemeRoot, type ThemeName } from '../lib/ui';
  import Diagnostics from './Diagnostics.svelte';
  import Overlay from './Overlay.svelte';
  import Sheet from './Sheet.svelte';

  const themes: { value: ThemeName; label: string }[] = [
    { value: 'glass', label: 'Glass' },
    { value: 'white', label: 'White' },
    { value: 'black', label: 'Black' },
    { value: 'washi', label: 'Japanese' },
  ];
  const accents = ['#0b6fe8', '#7a4dff', '#e0457b', '#17a673'];

  let theme = $state<ThemeName>('glass');
  let compare = $state(false);
  let accent = $state(accents[0]);

  function onkeydown(e: KeyboardEvent) {
    if ((e.target as HTMLElement)?.closest('input, textarea')) return;
    const i = Number(e.key) - 1;
    if (i >= 0 && i < themes.length && !e.ctrlKey && !e.altKey) theme = themes[i].value;
  }
</script>

<svelte:window {onkeydown} />

<div class="page" data-testid="gallery">
  <ThemeRoot theme="black" class="barroot" toasts={false}>
    <div class="bar">
      <strong class="name">Gallery</strong>
      <SegmentedControl
        label="Gallery theme"
        value={theme}
        onchange={(v) => (theme = v as ThemeName)}
        segments={themes}
      />
      <label class="opt">
        <input type="checkbox" data-testid="compare" bind:checked={compare} /> Compare all four
      </label>
      <span class="swatches" role="group" aria-label="Accent">
        {#each accents as c (c)}
          <button
            type="button"
            class="swatch"
            class:on={c === accent}
            style:background={c}
            aria-label="Accent {c}"
            onclick={() => (accent = c)}
          ></button>
        {/each}
      </span>
      {#if import.meta.env.DEV}<Overlay /><Diagnostics />{/if}
    </div>
  </ThemeRoot>

  <div class="stages" class:compare>
    {#if compare}
      {#each themes as t (t.value)}
        <div class="cell"><Sheet theme={t.value} {accent} label={t.label} /></div>
      {/each}
    {:else}
      <div class="cell">
        <Sheet {theme} {accent} label={themes.find((t) => t.value === theme)?.label} />
      </div>
    {/if}
  </div>
</div>

<style>
  .page {
    display: flex;
    flex-direction: column;
    height: 100vh;
    background: #0b0e2c;
    color: #e8eaff;
  }
  .page :global(.barroot) {
    flex: none;
    height: auto;
    background: #14173a;
  }
  .bar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 16px;
    padding: 10px 16px;
  }
  .name {
    font-size: 15px;
  }
  .opt {
    font-size: 13px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .swatches {
    display: inline-flex;
    gap: 8px;
  }
  .swatch {
    width: 22px;
    height: 22px;
    border-radius: 11px;
    border: 0;
    cursor: pointer;
  }
  .swatch.on {
    box-shadow:
      0 0 0 2px #14173a,
      0 0 0 4px var(--fg);
  }
  .stages {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: 1fr;
  }
  .stages.compare {
    grid-template-columns: 1fr 1fr;
    grid-template-rows: 1fr 1fr;
  }
  .cell {
    min-width: 0;
    min-height: 0;
  }
</style>
