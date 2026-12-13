import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Dialog from './Dialog.svelte';
import Dropdown from './Dropdown.svelte';
import DatePicker from './DatePicker.svelte';
import TimeList from './TimeList.svelte';
import SegmentedControl from './SegmentedControl.svelte';

afterEach(cleanup);

const options = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
  { value: 'c', label: 'Gamma' },
];

describe('Dropdown', () => {
  it('opens with the keyboard, moves, picks with Enter and closes', async () => {
    const onchange = vi.fn();
    render(Dropdown, { options, value: 'a', onchange, label: 'Letter' });
    const trigger = screen.getByRole('combobox', { name: 'Letter' });
    await fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(screen.getByRole('listbox')).toBeTruthy();
    expect(screen.getAllByRole('option')).toHaveLength(3);
    await fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    await fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(onchange).toHaveBeenCalledWith('b');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('marks the selected option and closes on Esc and outside click', async () => {
    render(Dropdown, { options, value: 'c', onchange: () => {}, label: 'Letter' });
    const trigger = screen.getByRole('combobox', { name: 'Letter' });
    await fireEvent.click(trigger);
    expect(screen.getByRole('option', { name: 'Gamma' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    await fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    await fireEvent.click(trigger);
    await fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('never renders a native select', () => {
    const { container } = render(Dropdown, { options, value: 'a', onchange: () => {}, label: 'x' });
    expect(container.querySelector('select')).toBeNull();
  });
});

describe('review fixes', () => {
  it('Dropdown with no options neither opens nor throws on Enter', async () => {
    render(Dropdown, { options: [], value: '', onchange: () => {}, label: 'Empty' });
    const trigger = screen.getByRole('combobox', { name: 'Empty' });
    await fireEvent.keyDown(trigger, { key: 'Enter' });
    await fireEvent.click(trigger);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('the trigger points at the listbox it controls', async () => {
    render(Dropdown, { options, value: 'a', onchange: () => {}, label: 'Letter' });
    const trigger = screen.getByRole('combobox', { name: 'Letter' });
    await fireEvent.click(trigger);
    const id = trigger.getAttribute('aria-controls')!;
    expect(screen.getByRole('listbox').id).toBe(id);
  });

  it('DatePicker keeps a keyboard tab stop after paging months, even from the 31st', async () => {
    render(DatePicker, {
      value: '2026-10-31',
      today: '2026-10-31',
      onchange: () => {},
      label: 'D',
    });
    await fireEvent.click(screen.getByRole('button', { name: 'D' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Next month' })); // November has 30 days
    const stops = screen.getAllByRole('button').filter((b) => b.getAttribute('tabindex') === '0');
    expect(stops.some((b) => b.getAttribute('data-key') === '2026-11-30')).toBe(true);
  });

  it('Tab closes the date picker so focus is not trapped in the floating layer', async () => {
    render(DatePicker, {
      value: '2026-10-31',
      today: '2026-10-31',
      onchange: () => {},
      label: 'D',
    });
    await fireEvent.click(screen.getByRole('button', { name: 'D' }));
    expect(screen.getByRole('dialog', { name: 'Choose a date' })).toBeTruthy();
    await fireEvent.keyDown(document, { key: 'Tab' });
    expect(screen.queryByRole('dialog', { name: 'Choose a date' })).toBeNull();
  });
});

describe('TimeList', () => {
  it('lists 15 minute steps and shows durations for an end time', async () => {
    render(TimeList, { value: 10 * 60, after: 9 * 60, onchange: () => {}, label: 'End' });
    await fireEvent.click(screen.getByRole('combobox', { name: 'End' }));
    expect(screen.getByRole('option', { name: '10:00 AM (1 hr)' })).toBeTruthy();
    expect(screen.getByRole('option', { name: '9:15 AM (15 min)' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /^9:00 AM/ })).toBeNull();
  });
});

describe('DatePicker', () => {
  it('opens on the value month, picks a day and offers Today and Clear', async () => {
    const onchange = vi.fn();
    render(DatePicker, {
      value: '2026-11-30',
      today: '2026-11-30',
      onchange,
      label: 'Until',
      clearable: true,
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Until' }));
    expect(screen.getByText('November 2026')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Mon, Nov 30, 2026' }).getAttribute('aria-pressed'),
    ).toBe('true');
    await fireEvent.click(screen.getByRole('button', { name: 'Fri, Nov 20, 2026' }));
    expect(onchange).toHaveBeenCalledWith('2026-11-20');
  });

  it('goes to the next month and clears', async () => {
    const onchange = vi.fn();
    render(DatePicker, {
      value: '2026-11-30',
      today: '2026-11-30',
      onchange,
      label: 'Until',
      clearable: true,
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Until' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
    expect(screen.getByText('December 2026')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onchange).toHaveBeenCalledWith('');
  });
});

describe('Dialog', () => {
  it('closes on Esc and submits on Ctrl+Enter', async () => {
    const onclose = vi.fn();
    const onsubmit = vi.fn();
    render(Dialog, {
      title: 'New event',
      onclose,
      onsubmit,
      children: (() => {}) as never,
    });
    expect(screen.getByRole('dialog', { name: 'New event' })).toBeTruthy();
    await fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    expect(onsubmit).toHaveBeenCalledOnce();
    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(onclose).toHaveBeenCalledOnce();
  });
});

describe('IME composition', () => {
  it('Dialog leaves Esc and Ctrl+Enter to the input method', async () => {
    const onclose = vi.fn();
    const onsubmit = vi.fn();
    render(Dialog, { title: 'x', onclose, onsubmit, children: (() => {}) as never });
    for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
      await fireEvent.keyDown(window, { key: 'Escape', ...composing });
      await fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true, ...composing });
    }
    expect(onclose).not.toHaveBeenCalled();
    expect(onsubmit).not.toHaveBeenCalled();
  });

  it('an open menu ignores Esc while composing', async () => {
    render(Dropdown, { options, value: 'a', onchange: () => {}, label: 'Letter' });
    const trigger = screen.getByRole('combobox', { name: 'Letter' });
    await fireEvent.click(trigger);
    await fireEvent.keyDown(trigger, { key: 'Escape', isComposing: true });
    expect(screen.getByRole('listbox')).toBeTruthy();
  });
});

describe('SegmentedControl', () => {
  it('reports presses and the pressed state', async () => {
    const onchange = vi.fn();
    render(SegmentedControl, {
      label: 'View',
      value: 'week',
      onchange,
      segments: [
        { value: 'day', label: 'Day' },
        { value: 'week', label: 'Week' },
        { value: 'month', label: 'Month' },
      ],
    });
    expect(screen.getByRole('button', { name: 'Week' }).getAttribute('aria-pressed')).toBe('true');
    await fireEvent.click(screen.getByRole('button', { name: 'Month' }));
    expect(onchange).toHaveBeenCalledWith('month');
  });
});
