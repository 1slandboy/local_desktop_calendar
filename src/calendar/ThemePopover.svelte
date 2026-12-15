<script lang="ts">
  // The theme picker (BUILD_V1.md 4.1, 4.8): four preview cards. There is no accent control.
  import { api, toDataError, type Theme } from '../lib/api';
  import Icon from '../lib/ui/Icon.svelte';
  import IconButton from '../lib/ui/IconButton.svelte';
  import Popover from '../lib/ui/Popover.svelte';
  import { focusFirst, trapTab } from '../lib/ui/panelKeys';
  import { calendar, notify } from './state.svelte';

  let {
    anchor,
    open,
    onclose,
  }: { anchor: HTMLElement | undefined; open: boolean; onclose: () => void } = $props();

  // The preview takes its colours from the theme class it carries: its panel, its text and its accent.
  const THEMES: { id: Theme; name: string; bg: string }[] = [
    { id: 'glass', name: 'Glass', bg: 'linear-gradient(135deg,#4f6dff,#a54bd8)' },
    { id: 'white', name: 'White', bg: 'linear-gradient(135deg,#dfe6ff,#f4e9ff)' },
    { id: 'black', name: 'Black', bg: 'linear-gradient(135deg,#1b1b20,#2c2c33)' },
    { id: 'washi', name: 'Japanese', bg: 'linear-gradient(135deg,#e9dcc4,#f6efe2)' },
  ];

  async function pick(theme: Theme) {
    try {
      await api.setTheme(theme);
    } catch (e) {
      notify(`Could not change the theme. ${toDataError(e).message}`, 'error');
    }
  }
</script>

<Popover {anchor} {open} {onclose} label="Theme" width={300}>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="panel" onkeydown={trapTab} use:focusFirst>
    <div class="head">
      <h2>Theme</h2>
      <IconButton label="Close theme" size={30} bare onclick={onclose}>
        <Icon name="close" size={12} stroke={2.6} />
      </IconButton>
    </div>
    <div class="grid">
      {#each THEMES as t (t.id)}
        <button
          type="button"
          class="card"
          aria-pressed={calendar.theme === t.id}
          onclick={() => void pick(t.id)}
        >
          <span class="preview th-{t.id}" style:background={t.bg}>
            <span class="bar"></span>
            <span class="line"></span>
            <span class="line2"></span>
            <span class="accent"></span>
          </span>
          <span class="name">{t.name}</span>
        </button>
      {/each}
    </div>
  </div>
</Popover>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  h2 {
    margin: 0;
    font-size: 14px;
    font-weight: 700;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .card {
    display: block;
    padding: 6px;
    border-radius: 14px;
    cursor: pointer;
    color: var(--fg);
    font: inherit;
    background: rgba(var(--ink), 0.06);
    border: 2px solid rgba(var(--ink), 0.14);
  }
  .card:hover {
    background: rgba(var(--ink), 0.1);
  }
  .card[aria-pressed='true'] {
    border-color: var(--accent);
  }
  .preview {
    position: relative;
    display: block;
    height: 64px;
    border-radius: 9px;
    overflow: hidden;
    color: var(--fg);
  }
  .preview > span {
    position: absolute;
  }
  .bar {
    inset: 10px;
    border-radius: 7px;
    background: var(--panel);
    border: 1px solid rgba(var(--ink), 0.25);
  }
  .line {
    left: 18px;
    top: 19px;
    width: 44%;
    height: 5px;
    border-radius: 3px;
    background: var(--fg);
    opacity: 0.85;
  }
  .line2 {
    left: 18px;
    top: 30px;
    width: 62%;
    height: 4px;
    border-radius: 2px;
    background: var(--fg);
    opacity: 0.35;
  }
  .accent {
    right: 18px;
    bottom: 18px;
    width: 12px;
    height: 12px;
    border-radius: 6px;
    background: var(--accent);
  }
  .name {
    display: block;
    padding: 8px 2px 2px;
    font-size: 13px;
    font-weight: 600;
    text-align: left;
  }
</style>
