<script lang="ts">
  import { recoveryMessage, TRUNCATED_MESSAGE } from '../lib/calendar/notices';
  import Icon from '../lib/ui/Icon.svelte';
  import IconButton from '../lib/ui/IconButton.svelte';
  import { calendar, closed } from './state.svelte';

  const recovery = $derived(
    calendar.status.state === 'ready' && !calendar.recoveryDismissed
      ? calendar.status.recovery
      : null,
  );
</script>

{#if recovery}
  <div class="strip" role="status">
    <Icon name="alert" size={16} stroke={2} />
    <span>{recoveryMessage(recovery)}</span>
    <IconButton label="Dismiss" size={28} bare onclick={() => (calendar.recoveryDismissed = true)}>
      <Icon name="close" size={12} />
    </IconButton>
  </div>
{/if}
{#if calendar.truncated && !closed()}
  <div class="strip" role="status">
    <Icon name="alert" size={16} stroke={2} />
    <span>{TRUNCATED_MESSAGE}</span>
  </div>
{/if}

<style>
  .strip {
    flex: none;
    display: flex;
    align-items: center;
    gap: 10px;
    margin: -8px 0;
    padding: 4px 6px 4px 12px;
    min-height: 34px;
    border-radius: 12px;
    border: 1px solid rgba(var(--ink), 0.18);
    background: var(--bar);
    font-size: 12.5px;
    line-height: 1.35;
  }
  .strip :global(svg) {
    flex: none;
  }
  span {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
</style>
