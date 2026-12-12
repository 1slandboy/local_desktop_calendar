// Typed access to the Rust core. The UI never touches the database or the window directly: it calls these
// commands and listens for core events. In a plain browser (pnpm dev, Playwright) there is no core, so an
// in-memory stand-in with the same shape is used.
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

/** The eight resize directions of a frameless window. */
export type ResizeDirection =
  'North' | 'South' | 'East' | 'West' | 'NorthEast' | 'NorthWest' | 'SouthEast' | 'SouthWest';
type TauriResizeDirection = Parameters<
  ReturnType<typeof getCurrentWindow>['startResizeDragging']
>[0];

export type ShellState = 'widget' | 'pill' | 'hidden';
export type Theme = 'glass' | 'white' | 'black' | 'washi';

export interface ShellInfo {
  state: ShellState;
  /** "on": native glass engaged. "off": draw the opaque tint. */
  glass: 'on' | 'off';
  glassDetail: string;
  /** CSS radius of the window corners in logical px (8 on Windows 11, 0 elsewhere). */
  cornerRadius: number;
  theme: Theme;
  /** Test builds only: which build this is. */
  build?: string | null;
  /** Set while the window is invisible for a pill <-> widget swap: draw the view, then call transitionReady(id). */
  transition?: number | null;
}

export interface Api {
  shellState(): Promise<ShellInfo>;
  /** The Hide (-) button: collapse to the pill. */
  collapse(): Promise<void>;
  /** A click on the pill: back to the widget. */
  expand(): Promise<void>;
  setTheme(theme: Theme): Promise<void>;
  /** The view of transition `id` is painted at the new size; the core can fade the window back in. */
  transitionReady(id: number): Promise<void>;
  onShellChanged(handler: (info: ShellInfo) => void): Promise<() => void>;
  startDragging(): Promise<void>;
  startResizeDragging(direction: ResizeDirection): Promise<void>;
}

const tauriApi: Api = {
  shellState: () => invoke<ShellInfo>('shell_state'),
  collapse: () => invoke('collapse'),
  expand: () => invoke('expand'),
  setTheme: (theme) => invoke('set_theme', { theme }),
  transitionReady: (id) => invoke('transition_ready', { id }),
  onShellChanged: (handler) => listen<ShellInfo>('shell-changed', (e) => handler(e.payload)),
  startDragging: () => getCurrentWindow().startDragging(),
  startResizeDragging: (direction) =>
    getCurrentWindow().startResizeDragging(direction as TauriResizeDirection),
};

/** Browser stand-in: same behaviour, no window. */
export function createMockApi(initial?: Partial<ShellInfo>): Api {
  let info: ShellInfo = {
    state: 'widget',
    glass: 'off',
    glassDetail: 'browser',
    cornerRadius: 8,
    theme: 'glass',
    ...initial,
  };
  const handlers = new Set<(info: ShellInfo) => void>();
  let transitions = 0;
  const set = (patch: Partial<ShellInfo>) => {
    info = { ...info, transition: null, ...patch };
    handlers.forEach((h) => h(info));
  };
  return {
    shellState: async () => info,
    collapse: async () => set({ state: 'pill', transition: ++transitions }),
    expand: async () => set({ state: 'widget', transition: ++transitions }),
    setTheme: async (theme) => set({ theme }),
    transitionReady: async () => {},
    onShellChanged: async (handler) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    startDragging: async () => {},
    startResizeDragging: async () => {},
  };
}

const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/** In a browser the initial state can be chosen in the URL: ?theme=white&glass=on&state=pill (dev and tests). */
function initialFromUrl(): Partial<ShellInfo> {
  const q = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
  const pick = <T extends string>(name: string, allowed: readonly T[]): T | undefined => {
    const v = q.get(name);
    return v && (allowed as readonly string[]).includes(v) ? (v as T) : undefined;
  };
  return {
    theme: pick('theme', ['glass', 'white', 'black', 'washi'] as const),
    glass: pick('glass', ['on', 'off'] as const),
    state: pick('state', ['widget', 'pill'] as const),
  };
}

export const api: Api = inTauri
  ? tauriApi
  : createMockApi(
      Object.fromEntries(Object.entries(initialFromUrl()).filter(([, v]) => v !== undefined)),
    );
