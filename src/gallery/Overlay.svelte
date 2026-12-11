<script lang="ts">
  // Dev-only: lay a screenshot of the mockup over the gallery to compare by eye.
  // The image is read from the user's own disk into an object URL. It is never uploaded or stored.
  let url = $state('');
  let opacity = $state(50);
  let visible = $state(true);
  let offsetX = $state(0);
  let offsetY = $state(0);

  function pick(e: Event) {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(file);
  }
</script>

<div class="bar">
  <label>
    Mockup screenshot
    <input type="file" accept="image/*" onchange={pick} />
  </label>
  <label>Opacity <input type="range" min="0" max="100" bind:value={opacity} /></label>
  <label>X <input type="number" bind:value={offsetX} /></label>
  <label>Y <input type="number" bind:value={offsetY} /></label>
  <label><input type="checkbox" bind:checked={visible} /> Show</label>
</div>

{#if url && visible}
  <img
    class="overlay"
    src={url}
    alt=""
    style:opacity={opacity / 100}
    style:transform="translate({offsetX}px, {offsetY}px)"
  />
{/if}

<style>
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 14px;
    font-size: 12px;
  }
  label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  input[type='number'] {
    width: 56px;
    height: 28px;
    padding: 0 6px;
    border-radius: 6px;
    border: 1px solid rgba(var(--ink), 0.3);
    background: rgba(var(--ink), 0.1);
    color: inherit;
  }
  .overlay {
    position: fixed;
    left: 0;
    top: 0;
    max-width: none;
    pointer-events: none;
    z-index: 1000;
  }
</style>
