<script lang="ts" module>
  export type Placement = 'bottom-start' | 'bottom-end';
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import { composing } from './ime';
  import { portal } from './portal';

  let {
    anchor,
    onclose,
    label,
    role = 'listbox',
    minWidth = 170,
    width,
    maxHeight,
    id,
    closeOnTab,
    placement = 'bottom-start',
    variant = 'menu',
    el = $bindable(),
    children,
  }: {
    anchor: HTMLElement;
    onclose: () => void;
    label: string;
    role?: string;
    minWidth?: number;
    width?: number;
    /** Cap in px. Menus default to 260. The height is also clamped to the room in the layer. */
    maxHeight?: number;
    id?: string;
    /** Tab closes the floating element (default for menus and pickers; panels keep Tab inside). */
    closeOnTab?: boolean;
    placement?: Placement;
    variant?: 'menu' | 'picker' | 'panel';
    el?: HTMLElement;
    children: Snippet;
  } = $props();

  let left = $state(0);
  let top = $state(0);
  let ready = $state(false);
  let limit = $state<number | undefined>(undefined);
  const cap = $derived(maxHeight ?? (variant === 'menu' ? 260 : undefined));
  const tabCloses = $derived(closeOnTab ?? variant !== 'panel');

  function place() {
    if (!el || !anchor) return;
    const root = el.closest('[data-theme-root]') as HTMLElement | null;
    const r = (root ?? document.body).getBoundingClientRect();
    const a = anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    // Natural height: content height plus the 1px border (scrollHeight ignores max-height).
    const natural = el.scrollHeight + 2;
    const wanted = cap ? Math.min(natural, cap) : natural;
    const below = r.height - (a.bottom - r.top) - 6 - 8;
    const above = a.top - r.top - 6 - 8;
    // Open below when it fits (or there is more room below); otherwise flip above.
    const useBelow = wanted <= below || below >= above;
    const room = useBelow ? below : above;
    const h = Math.min(wanted, room);
    const y = useBelow ? a.bottom - r.top + 6 : a.top - r.top - 6 - h;
    let x = placement === 'bottom-end' ? a.right - w : a.left;
    x = Math.max(8, Math.min(x - r.left, r.width - w - 8));
    left = x;
    top = Math.max(8, y);
    // Menus never exceed 260 px or the room available; the cap stays put if the options grow.
    limit =
      variant === 'menu'
        ? Math.max(68, Math.floor(Math.min(cap ?? room, room)))
        : // A panel (the defaults view with ten rows) never grows past the widget: it scrolls instead.
          variant === 'panel'
          ? Math.max(120, Math.floor(room))
          : undefined;
    ready = true;
  }

  $effect(() => {
    if (!el) return;
    place();
    // Re-place when the size changes (e.g. the date picker has 4, 5 or 6 rows depending on the month).
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place);
    observer?.observe(el);
    const inside = (t: EventTarget | null) =>
      t instanceof Node &&
      (el!.contains(t) ||
        anchor.contains(t) ||
        // Hide collapses the widget with the popover still open (4.8), as it does for the card.
        (t instanceof Element && !!t.closest('[data-keeps-popover]')));
    const onPointer = (e: PointerEvent) => {
      if (!inside(e.target)) onclose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (composing(e)) return;
      if (e.key === 'Tab' && tabCloses) {
        onclose(); // focus moves on naturally; the floating element must not trap it
        anchor.focus({ preventScroll: true });
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation(); // close the menu first; the dialog behind it stays open
        onclose();
        anchor.focus({ preventScroll: true });
      }
    };
    const onScroll = (e: Event) => {
      const t = e.target;
      // A text field scrolls its own text (on blur, for one): that moves nothing on the page.
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return;
      if (!(t instanceof Node && el!.contains(t))) onclose();
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onclose);
    return () => {
      observer?.disconnect();
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onclose);
    };
  });
</script>

<div
  bind:this={el}
  use:portal={'floating'}
  {id}
  class="floating {variant}"
  {role}
  aria-label={label}
  style:left="{left}px"
  style:top="{top}px"
  style:width={width ? `${width}px` : undefined}
  style:min-width={width ? undefined : `${Math.max(anchor.offsetWidth, minWidth)}px`}
  style:max-height={limit !== undefined ? `${limit}px` : cap ? `${cap}px` : undefined}
  style:visibility={ready ? 'visible' : 'hidden'}
>
  {@render children()}
</div>

<style>
  .floating {
    position: absolute;
    box-sizing: border-box;
    color: var(--fg);
    backdrop-filter: blur(30px);
    -webkit-backdrop-filter: blur(30px);
    border: 1px solid rgba(var(--ink), 0.22);
  }
  .menu {
    overflow: auto;
    padding: 6px;
    border-radius: 12px;
    background: var(--menu);
    box-shadow: 0 14px 34px rgba(5, 8, 30, 0.5);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .picker {
    padding: 10px;
    border-radius: 14px;
    background: var(--menu);
    box-shadow: 0 14px 34px rgba(5, 8, 30, 0.45);
  }
  .panel {
    overflow-y: auto;
    padding: 14px;
    border-radius: 18px;
    /* Solid, like the editor and the card (4.8): no transparency, no blur. */
    background: var(--panel-solid);
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
    box-shadow: 0 20px 50px rgba(5, 8, 30, 0.45);
  }
</style>
