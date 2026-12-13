<script lang="ts">
  import { EVENT_COLORS } from '../lib/editor/form';

  let {
    value,
    calendarColor,
    onchange,
  }: {
    /** null: the calendar's colour. */
    value: string | null;
    calendarColor: string;
    onchange: (value: string | null) => void;
  } = $props();

  const options = [
    { color: null, name: 'Calendar colour' },
    ...EVENT_COLORS.map((color, i) => ({ color, name: `Colour ${i + 1}` })),
  ];
</script>

<div class="swatches">
  {#each options as option (option.name)}
    <button
      type="button"
      class="swatch"
      class:own={option.color === null}
      style:background={option.color ?? calendarColor}
      aria-label={option.name}
      aria-pressed={value === option.color}
      onclick={() => onchange(option.color)}
    ></button>
  {/each}
</div>

<style>
  .swatches {
    display: flex;
    gap: 6px;
    height: 40px;
    align-items: center;
  }
  .swatch {
    flex: none;
    width: 28px;
    height: 28px;
    padding: 0;
    border-radius: 14px;
    border: 2px solid rgba(var(--ink), 0.2);
    cursor: pointer;
  }
  .own {
    box-shadow: inset 0 0 0 4px var(--panel);
  }
  .swatch[aria-pressed='true'] {
    border: 3px solid var(--fg);
  }
</style>
