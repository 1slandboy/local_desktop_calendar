export type LayerName = 'dialog' | 'floating' | 'toast';

/**
 * Svelte action: moves the node into one of the ThemeRoot layers so it can float above the
 * widget content (and spill past a dialog) without changing the size of its parent.
 */
export function portal(node: HTMLElement, layer: LayerName = 'floating') {
  const root = node.closest('[data-theme-root]');
  const target = root?.querySelector(`:scope > [data-layer="${layer}"]`) ?? document.body;
  target.appendChild(node);
  return {
    destroy() {
      node.remove();
    },
  };
}
