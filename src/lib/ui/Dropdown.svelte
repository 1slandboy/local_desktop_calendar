<script lang="ts" module>
  export interface DropdownOption {
    value: string;
    label: string;
    /** Optional colour dot (calendars). */
    dot?: string;
  }
</script>

<script lang="ts">
  import Floating from './Floating.svelte';
  import { composing } from './ime';
  import Icon, { type IconName } from './Icon.svelte';

  let {
    options,
    value,
    onchange,
    label,
    width,
    disabled = false,
    icon = 'chevron-down',
  }: {
    options: DropdownOption[];
    value: string;
    onchange: (value: string) => void;
    label: string;
    width?: number | string;
    disabled?: boolean;
    /** Trailing icon: a chevron for lists, a clock for the time list. */
    icon?: IconName;
  } = $props();

  const uid = $props.id();
  let open = $state(false);
  let active = $state(0);
  let trigger = $state<HTMLButtonElement>();
  let menu = $state<HTMLElement>();

  const selected = $derived(options.find((o) => o.value === value));
  const selectedIndex = $derived(options.findIndex((o) => o.value === value));

  function openMenu() {
    if (disabled || options.length === 0) return;
    active = Math.max(0, selectedIndex);
    open = true;
  }
  function closeMenu() {
    open = false;
  }
  function pick(i: number) {
    if (!options[i]) return;
    onchange(options[i].value);
    closeMenu();
    trigger?.focus({ preventScroll: true });
  }

  // Keep the active row valid if the options change while the menu is open.
  $effect(() => {
    if (active > options.length - 1) active = Math.max(0, options.length - 1);
  });

  // Centre the selected row when the menu opens; afterwards keep the active row visible.
  let centred = false;
  $effect(() => {
    if (!open || !menu) {
      centred = false;
      return;
    }
    const row = menu.children[active] as HTMLElement | undefined;
    if (!row) return;
    if (!centred) {
      menu.scrollTop = row.offsetTop - menu.clientHeight / 2 + row.offsetHeight / 2;
      centred = true;
    } else if (row.offsetTop < menu.scrollTop) {
      menu.scrollTop = row.offsetTop - 6;
    } else if (row.offsetTop + row.offsetHeight > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = row.offsetTop + row.offsetHeight - menu.clientHeight + 6;
    }
  });

  function onkeydown(e: KeyboardEvent) {
    // Ctrl+Enter belongs to the dialog (save).
    if (e.ctrlKey || e.metaKey || composing(e)) return;
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        openMenu();
      }
      return;
    }
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        active = Math.min(options.length - 1, active + 1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        active = Math.max(0, active - 1);
        break;
      case 'Home':
        e.preventDefault();
        active = 0;
        break;
      case 'End':
        e.preventDefault();
        active = options.length - 1;
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        pick(active);
        break;
      case 'Tab':
        closeMenu();
        break;
    }
  }
</script>

<div
  class="dropdown"
  style:width={typeof width === 'number' ? `${width}px` : width}
  style:flex={width === undefined ? undefined : 'none'}
>
  <button
    bind:this={trigger}
    type="button"
    class="trigger"
    role="combobox"
    aria-haspopup="listbox"
    aria-expanded={open}
    aria-controls="{uid}-list"
    aria-activedescendant={open ? `${uid}-opt-${active}` : undefined}
    aria-label={label}
    {disabled}
    onclick={() => (open ? closeMenu() : openMenu())}
    {onkeydown}
  >
    {#if selected?.dot}<span class="dot" style:background={selected.dot}></span>{/if}
    <span class="text">{selected?.label ?? ''}</span>
    <span class="chevron">
      {#if icon === 'chevron-down'}<Icon name="chevron-down" size={12} stroke={2.6} />{:else}<Icon
          name={icon}
          size={15}
          stroke={2}
        />{/if}
    </span>
  </button>

  {#if open && trigger}
    <Floating
      id="{uid}-list"
      anchor={trigger}
      onclose={closeMenu}
      {label}
      role="listbox"
      bind:el={menu}
    >
      {#each options as option, i (option.value)}
        <button
          type="button"
          id="{uid}-opt-{i}"
          class="option"
          class:active={i === active}
          role="option"
          tabindex="-1"
          aria-selected={option.value === value}
          onmouseenter={() => (active = i)}
          onclick={() => pick(i)}
        >
          {#if option.dot}<span class="dot" style:background={option.dot}></span>{/if}
          {option.label}
        </button>
      {/each}
    </Floating>
  {/if}
</div>

<style>
  .dropdown {
    position: relative;
    min-width: 0;
  }
  .trigger {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 40px;
    padding: 0 12px;
    border-radius: 10px;
    border: 1px solid rgba(var(--ink), 0.25);
    background: rgba(var(--ink), 0.1);
    color: var(--fg);
    font-size: 14px;
    text-align: left;
    cursor: pointer;
    transition: background 0.2s;
  }
  .trigger:hover:not(:disabled) {
    background: rgba(var(--ink), 0.14);
  }
  .trigger:focus-visible,
  .trigger[aria-expanded='true'] {
    border-color: rgba(var(--ink), 0.6);
    background: rgba(var(--ink), 0.14);
  }
  .trigger:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .text {
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .chevron {
    flex: none;
    display: flex;
    opacity: 0.75;
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 4px;
    flex: none;
  }
  .option {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 34px;
    flex: none;
    padding: 0 10px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--fg);
    font-size: 14px;
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
  }
  .option.active {
    background: rgba(var(--ink), 0.12);
  }
  .option[aria-selected='true'] {
    background: rgba(var(--ink), 0.18);
    font-weight: 600;
  }
</style>
