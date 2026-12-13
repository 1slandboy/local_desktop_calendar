<script lang="ts">
  import Button from '../lib/ui/Button.svelte';
  import Icon from '../lib/ui/Icon.svelte';
  import Input from '../lib/ui/Input.svelte';
  import { openNew } from '../lib/editor/state.svelte';
  import { calendar, closed, quickAdd } from './state.svelte';

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.isComposing) void quickAdd();
  }
</script>

<div class="footer">
  <Input
    size="lg"
    label="Quick add event"
    placeholder="Quick add…  e.g. Dinner Friday 7pm"
    maxlength={500}
    disabled={closed()}
    bind:value={() => calendar.draft, (v) => (calendar.draft = String(v))}
    {onkeydown}
  />
  <Button size="lg" disabled={closed()} onclick={() => void quickAdd()}>Add</Button>
  <Button
    size="lg"
    variant="primary"
    disabled={closed()}
    onclick={() => openNew(calendar.selected)}
  >
    <Icon name="plus" size={14} stroke={2.8} />New event
  </Button>
</div>

<style>
  .footer {
    flex: none;
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .footer > :global(.btn) {
    flex: none;
  }
</style>
