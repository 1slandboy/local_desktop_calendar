<script lang="ts">
  import { tick, untrack, type Snippet } from 'svelte';
  import { composing } from './ime';
  import { portal } from './portal';
  import IconButton from './IconButton.svelte';
  import Icon from './Icon.svelte';

  let {
    title,
    onclose,
    onescape,
    onsubmit,
    busy = false,
    scroll = 0,
    onscroll,
    children,
    footer,
  }: {
    title: string;
    onclose: () => void;
    /** Esc, when it should differ from the close button. */
    onescape?: () => void;
    /** The contents take no input (a save is running). */
    busy?: boolean;
    /** The panel's scroll position when it is drawn (again), and each change of it. */
    scroll?: number;
    onscroll?: (top: number) => void;
    /** Called on Ctrl+Enter. */
    onsubmit?: () => void;
    children: Snippet;
    footer?: Snippet;
  } = $props();

  let panel = $state<HTMLElement>();
  let previous: HTMLElement | null = null;

  $effect(() => {
    previous = document.activeElement as HTMLElement | null;
    const field = panel?.querySelector<HTMLElement>('.body input, .body textarea');
    (field ?? panel)?.focus({ preventScroll: true });
    const top = untrack(() => scroll);
    if (panel && top) panel.scrollTop = top;
    return () => previous?.focus?.({ preventScroll: true });
  });

  // An inert field loses the focus: give it back if nothing else has taken it.
  $effect.pre(() => {
    if (!busy) return;
    const held = document.activeElement as HTMLElement | null;
    return () =>
      void tick().then(() => {
        if (document.activeElement === document.body && panel?.contains(held)) held?.focus();
      });
  });

  // A floating menu that is open handles Esc first (and stops it), so this only runs when the
  // dialog itself should close.
  function onkeydown(e: KeyboardEvent) {
    if (composing(e)) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      (onescape ?? onclose)();
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && onsubmit) {
      e.preventDefault();
      onsubmit();
    } else if (e.key === 'Tab' && panel) {
      const f = [
        ...panel.querySelectorAll<HTMLElement>('button, input, textarea, [tabindex="0"]'),
      ].filter((n) => !n.hasAttribute('disabled') && n.tabIndex >= 0);
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      // Focus can fall outside (a button that went away): bring it back instead of going behind.
      if (!panel.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }
</script>

<svelte:window {onkeydown} />

<!-- Scrim over the widget; the panel scrolls inside itself. -->
<div class="scrim" use:portal={'dialog'}>
  <div
    bind:this={panel}
    class="panel"
    role="dialog"
    aria-modal="true"
    aria-label={title}
    onscroll={(e) => {
      // A last scroll event can arrive after the dialog is gone, when the position reads 0.
      if (e.currentTarget.isConnected) onscroll?.(e.currentTarget.scrollTop);
    }}
  >
    <div class="head" inert={busy}>
      <h2>{title}</h2>
      <IconButton label="Close" onclick={onclose}><Icon name="close" size={12} /></IconButton>
    </div>
    <div class="body" inert={busy}>{@render children()}</div>
    {#if footer}<div class="foot" inert={busy}>{@render footer()}</div>{/if}
  </div>
</div>

<style>
  .scrim {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    background: var(--scrim);
    border-radius: var(--window-radius, 8px);
  }
  .panel {
    width: min(620px, 100%);
    max-height: 100%;
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 22px;
    border-radius: 22px;
    overflow-y: auto;
    /* A control focused at the edge is scrolled far enough in for its 4 px focus ring. */
    scroll-padding-block: 8px;
    /* Solid: in the transparent window a backdrop blur does nothing, and the calendar showed through (step 5). */
    background: var(--panel-solid);
    color: var(--fg);
    border: 1px solid rgba(var(--ink), 0.22);
    box-shadow: 0 24px 60px rgba(5, 8, 30, 0.55);
    animation: viewIn 0.45s cubic-bezier(0.2, 0.9, 0.25, 1) backwards;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  h2 {
    flex: 1;
    margin: 0;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: -0.3px;
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .foot {
    display: flex;
    align-items: center;
    gap: 10px;
  }
</style>
