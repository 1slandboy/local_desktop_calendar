<script lang="ts">
  // The minimized pill (BUILD_V1.md 4.11): the same window at 360x64. A click opens the widget exactly as it was;
  // pressing and moving drags the pill instead.
  import { api } from '../lib/api';
  import Icon from '../lib/ui/Icon.svelte';

  const now = new Date();
  const month = now.toLocaleDateString('en-US', { month: 'short' }).toUpperCase();
  const day = now.getDate();

  let start: { x: number; y: number } | null = null;
  let dragging = false;

  function down(e: PointerEvent) {
    start = { x: e.clientX, y: e.clientY };
    dragging = false;
  }
  function move(e: PointerEvent) {
    if (!start || dragging) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) {
      dragging = true;
      api.startDragging();
    }
  }
  function up() {
    if (start && !dragging) api.expand();
    start = null;
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      api.expand();
    }
  }
</script>

<div
  class="pill"
  role="button"
  tabindex="0"
  aria-label="Open the calendar"
  onpointerdown={down}
  onpointermove={move}
  onpointerup={up}
  onkeydown={key}
>
  <div class="date" aria-hidden="true">
    <span class="month">{month}</span>
    <span class="day">{day}</span>
  </div>
  <div class="text">
    <div class="title">Nothing scheduled today</div>
    <div class="sub">Today · 0 events</div>
  </div>
  <span class="chevron"><Icon name="chevron-right" size={16} /></span>
</div>

<style>
  .pill {
    box-sizing: border-box;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 0 16px 0 12px;
    border-radius: var(--window-radius, 8px);
    background: var(--glass);
    color: var(--fg);
    cursor: pointer;
    user-select: none;
  }
  .date {
    flex: none;
    width: 40px;
    height: 40px;
    border-radius: 20px;
    background: var(--accent);
    color: var(--on-accent);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    line-height: 1;
  }
  .month {
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.4px;
  }
  .day {
    margin-top: 2px;
    font-size: 16px;
    font-weight: 700;
  }
  .text {
    flex: 1;
    min-width: 0;
  }
  .title {
    font-size: 14px;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sub {
    margin-top: 2px;
    font-size: 12px;
    color: rgba(var(--ink), 0.75);
  }
  .chevron {
    flex: none;
    display: flex;
    opacity: 0.8;
  }
</style>
