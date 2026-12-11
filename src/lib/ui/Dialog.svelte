<script lang="ts">
  import type { Snippet } from 'svelte';
  import { portal } from './portal';
  import IconButton from './IconButton.svelte';
  import Icon from './Icon.svelte';

  let {
    title,
    onclose,
    onsubmit,
    children,
    footer,
  }: {
    title: string;
    onclose: () => void;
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
    return () => previous?.focus?.({ preventScroll: true });
  });

  // A floating menu that is open handles Esc first (and stops it), so this only runs when the
  // dialog itself should close.
  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onclose();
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
      if (e.shiftKey && document.activeElement === first) {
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
  <div bind:this={panel} class="panel" role="dialog" aria-modal="true" aria-label={title}>
    <div class="head">
      <h2>{title}</h2>
      <IconButton label="Close" onclick={onclose}><Icon name="close" size={14} /></IconButton>
    </div>
    <div class="body">{@render children()}</div>
    {#if footer}<div class="foot">{@render footer()}</div>{/if}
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
    border-radius: inherit;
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
    background: var(--panel);
    color: var(--fg);
    backdrop-filter: blur(40px) saturate(170%);
    -webkit-backdrop-filter: blur(40px) saturate(170%);
    border: 1px solid rgba(var(--ink), 0.22);
    animation: popIn 0.35s cubic-bezier(0.2, 0.9, 0.25, 1) both;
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
    letter-spacing: -0.4px;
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
