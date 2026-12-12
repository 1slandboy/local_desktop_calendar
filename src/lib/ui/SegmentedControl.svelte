<script lang="ts">
  interface Segment {
    value: string;
    label: string;
  }

  let {
    segments,
    value,
    onchange,
    label,
  }: {
    segments: Segment[];
    value: string;
    onchange: (value: string) => void;
    label: string;
  } = $props();

  const index = $derived(
    Math.max(
      0,
      segments.findIndex((s) => s.value === value),
    ),
  );

  function onkeydown(e: KeyboardEvent) {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const nextIndex = (index + step + segments.length) % segments.length;
    onchange(segments[nextIndex].value);
    const buttons = (e.currentTarget as HTMLElement).querySelectorAll('button');
    buttons[nextIndex]?.focus();
  }
</script>

<!-- Track padding 4, radius 22; each button 72x36; the thumb slides on transform only. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="segmented" role="group" aria-label={label} {onkeydown}>
  <div class="thumb" style:transform="translateX(calc({index} * var(--segment-width, 72px)))"></div>
  {#each segments as segment (segment.value)}
    <button
      type="button"
      class="seg"
      aria-pressed={segment.value === value}
      onclick={() => onchange(segment.value)}
    >
      {segment.label}
    </button>
  {/each}
</div>

<style>
  .segmented {
    position: relative;
    flex: none;
    display: flex;
    padding: 4px;
    border-radius: 22px;
    background: rgba(var(--ink), 0.12);
  }
  .thumb {
    position: absolute;
    top: 4px;
    left: 4px;
    width: var(--segment-width, 72px);
    height: 36px;
    border-radius: 18px;
    background: var(--thumb);
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.22);
    transition: transform 0.55s cubic-bezier(0.34, 1.45, 0.5, 1);
  }
  .seg {
    position: relative;
    width: var(--segment-width, 72px);
    height: 36px;
    border: 0;
    border-radius: 18px;
    background: transparent;
    font-size: 13.5px;
    font-weight: 600;
    cursor: pointer;
    color: rgba(var(--ink), 0.88);
    transition: color 0.35s;
  }
  .seg[aria-pressed='true'] {
    color: var(--thumb-fg);
  }
</style>
