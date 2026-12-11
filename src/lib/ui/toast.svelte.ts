export interface ToastItem {
  id: number;
  message: string;
}

let nextId = 1;

/** Reactive list of visible toasts (shared by every ThemeRoot; the gallery shows one at a time). */
export const toasts = $state<{ items: ToastItem[] }>({ items: [] });

export function showToast(message: string, ms = 3200): number {
  const id = nextId++;
  toasts.items = [...toasts.items, { id, message }];
  setTimeout(() => dismissToast(id), ms);
  return id;
}

export function dismissToast(id: number): void {
  toasts.items = toasts.items.filter((t) => t.id !== id);
}
