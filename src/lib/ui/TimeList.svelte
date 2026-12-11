<script lang="ts">
  import { timeOptions } from '../datetime';
  import Dropdown from './Dropdown.svelte';

  let {
    value,
    onchange,
    label,
    after,
    width,
  }: {
    /** Minutes since midnight. */
    value: number;
    onchange: (minutes: number) => void;
    label: string;
    /** For an end-time list: the start time, so options show durations. */
    after?: number;
    width?: number | string;
  } = $props();

  const options = $derived(
    timeOptions(value, after).map((o) => ({ value: String(o.value), label: o.label })),
  );
</script>

<!-- A floating 15-minute list that opens scrolled to the selected time. -->
<Dropdown
  {options}
  value={String(value)}
  onchange={(v) => onchange(Number(v))}
  {label}
  {width}
  icon="clock"
/>
