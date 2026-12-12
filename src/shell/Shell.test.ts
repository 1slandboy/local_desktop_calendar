import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import Shell from './Shell.svelte';

beforeEach(async () => {
  await api.expand(); // the browser stand-in starts as the widget
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('widget', () => {
  it('shows the calendar and Tasks columns and the Hide button', async () => {
    render(Shell);
    expect(await screen.findByLabelText('Tasks')).toBeTruthy();
    expect(screen.getByLabelText('Calendar')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hide' })).toBeTruthy();
  });

  it('Hide collapses to the pill', async () => {
    render(Shell);
    await fireEvent.click(await screen.findByRole('button', { name: 'Hide' }));
    expect(await screen.findByRole('button', { name: 'Open the calendar' })).toBeTruthy();
    expect(screen.queryByLabelText('Tasks')).toBeNull();
  });

  it('has eight invisible resize handles that start a resize in their direction', async () => {
    const spy = vi.spyOn(api, 'startResizeDragging').mockResolvedValue();
    const { container } = render(Shell);
    await screen.findByLabelText('Tasks');
    const handles = container.querySelectorAll('[data-resize]');
    expect(handles).toHaveLength(8);
    await fireEvent.pointerDown(container.querySelector('[data-resize="NorthWest"]')!);
    expect(spy).toHaveBeenCalledWith('NorthWest');
  });

  it('dragging a header moves the window, but pressing a button does not', async () => {
    const spy = vi.spyOn(api, 'startDragging').mockResolvedValue();
    const { container } = render(Shell);
    await screen.findByLabelText('Tasks');
    await fireEvent.pointerDown(container.querySelector('.calendar .head')!);
    expect(spy).toHaveBeenCalledTimes(1);
    await fireEvent.pointerDown(screen.getByRole('button', { name: 'Hide' }));
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('pill', () => {
  async function pill() {
    await api.collapse();
    render(Shell);
    return screen.findByRole('button', { name: 'Open the calendar' });
  }

  it('a click (no movement) expands to the widget', async () => {
    const el = await pill();
    await fireEvent.pointerDown(el, { clientX: 10, clientY: 10 });
    await fireEvent.pointerUp(el, { clientX: 10, clientY: 10 });
    expect(await screen.findByLabelText('Tasks')).toBeTruthy();
  });

  it('pressing and moving drags the pill and does not expand it', async () => {
    const drag = vi.spyOn(api, 'startDragging').mockResolvedValue();
    const expand = vi.spyOn(api, 'expand');
    const el = await pill();
    await fireEvent.pointerDown(el, { clientX: 10, clientY: 10 });
    await fireEvent.pointerMove(el, { clientX: 40, clientY: 10 });
    await fireEvent.pointerUp(el, { clientX: 40, clientY: 10 });
    expect(drag).toHaveBeenCalledOnce();
    expect(expand).not.toHaveBeenCalled();
  });

  it('Enter opens it from the keyboard', async () => {
    const el = await pill();
    await fireEvent.keyDown(el, { key: 'Enter' });
    expect(await screen.findByLabelText('Tasks')).toBeTruthy();
  });

  it('shows the date circle and the (placeholder) summary', async () => {
    await pill();
    expect(screen.getByText('Nothing scheduled today')).toBeTruthy();
    expect(screen.getByText('Today · 0 events')).toBeTruthy();
  });
});

describe('glass mode and corner radius come from the core', () => {
  it('reflects glass on/off and the radius on the root', async () => {
    await api.setTheme('washi');
    const { container } = render(Shell);
    await screen.findByLabelText('Tasks');
    const root = container.querySelector('[data-theme-root]') as HTMLElement;
    await waitFor(() => expect(root.dataset.theme).toBe('washi'));
    expect(root.getAttribute('data-glass')).toBe('off');
    expect(root.style.getPropertyValue('--window-radius')).toBe('8px');
    await api.setTheme('glass');
  });
});

describe('pill <-> widget swap', () => {
  it('reports the new view as painted, with the id of the transition, after it is drawn', async () => {
    const ready = vi.spyOn(api, 'transitionReady').mockResolvedValue();
    render(Shell);
    await fireEvent.click(await screen.findByRole('button', { name: 'Hide' }));
    await waitFor(() => expect(ready).toHaveBeenCalled());
    // The pill is already in the DOM when the report is sent.
    const pill = screen.getByRole('button', { name: 'Open the calendar' });
    const first = ready.mock.calls.at(-1)![0];
    const count = ready.mock.calls.length;
    await fireEvent.pointerDown(pill, { clientX: 5, clientY: 5 });
    await fireEvent.pointerUp(pill, { clientX: 5, clientY: 5 });
    await waitFor(() => expect(ready.mock.calls.length).toBeGreaterThan(count));
    expect(ready.mock.calls.at(-1)![0]).toBeGreaterThan(first);
    expect(screen.getByLabelText('Tasks')).toBeTruthy();
  });

  it('does not report anything for changes that are not a swap', async () => {
    const ready = vi.spyOn(api, 'transitionReady').mockResolvedValue();
    render(Shell);
    await screen.findByLabelText('Tasks');
    await api.setTheme('white');
    await new Promise((r) => setTimeout(r, 100));
    expect(ready).not.toHaveBeenCalled();
    await api.setTheme('glass');
  });

  it('draws the views without an entry animation (the core fades the whole window)', async () => {
    const { container } = render(Shell);
    await screen.findByLabelText('Tasks');
    expect(getComputedStyle(container.querySelector('.widget')!).animationName).not.toMatch(
      /viewIn/,
    );
  });
});

describe('a hidden window', () => {
  it('keeps the view it had, so no other view can be the first thing seen next time', async () => {
    const handlers: ((i: Awaited<ReturnType<typeof api.shellState>>) => void)[] = [];
    vi.spyOn(api, 'onShellChanged').mockImplementation(async (h) => {
      handlers.push(h);
      return () => {};
    });
    await api.collapse();
    render(Shell);
    const info = await api.shellState();
    await screen.findByRole('button', { name: 'Open the calendar' });
    handlers.forEach((h) => h({ ...info, state: 'hidden', transition: null }));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByRole('button', { name: 'Open the calendar' })).toBeTruthy();
    expect(screen.queryByLabelText('Tasks')).toBeNull();
  });
});
