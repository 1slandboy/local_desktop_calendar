<script lang="ts">
  // Invisible resize handles on all four edges (10 px) and all four corners (22 px). No visible resize mark.
  import { api, type ResizeDirection } from '../lib/api';

  const handles: { direction: ResizeDirection; style: string }[] = [
    { direction: 'North', style: 'top:0;left:22px;right:22px;height:10px;cursor:ns-resize' },
    { direction: 'South', style: 'bottom:0;left:22px;right:22px;height:10px;cursor:ns-resize' },
    { direction: 'West', style: 'left:0;top:22px;bottom:22px;width:10px;cursor:ew-resize' },
    { direction: 'East', style: 'right:0;top:22px;bottom:22px;width:10px;cursor:ew-resize' },
    { direction: 'NorthWest', style: 'top:0;left:0;width:22px;height:22px;cursor:nwse-resize' },
    { direction: 'NorthEast', style: 'top:0;right:0;width:22px;height:22px;cursor:nesw-resize' },
    { direction: 'SouthWest', style: 'bottom:0;left:0;width:22px;height:22px;cursor:nesw-resize' },
    { direction: 'SouthEast', style: 'bottom:0;right:0;width:22px;height:22px;cursor:nwse-resize' },
  ];
</script>

{#each handles as handle (handle.direction)}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="handle"
    data-resize={handle.direction}
    style={handle.style}
    onpointerdown={(e) => {
      e.preventDefault();
      api.startResizeDragging(handle.direction);
    }}
  ></div>
{/each}

<style>
  .handle {
    position: absolute;
    z-index: 5;
  }
</style>
