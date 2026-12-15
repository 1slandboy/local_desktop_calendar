import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import { listenForNoteFlush, resetNoteSessionForTests } from '../lib/note/session';
import { toasts } from '../lib/ui/toast.svelte';
import Shell from './Shell.svelte';
import TasksNote from './TasksNote.svelte';

const exec = vi.fn(() => true);

beforeEach(async () => {
  (document as unknown as { execCommand: unknown }).execCommand = exec; // jsdom has none
  exec.mockClear();
  toasts.items = [];
  await api.setNote('');
  await api.expand();
  resetNoteSessionForTests(); // an editor of the previous test may have left unsaved text behind
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function editor() {
  const el = (await screen.findByRole('textbox', { name: 'Tasks note' })) as HTMLElement;
  await waitFor(() => expect(el.getAttribute('contenteditable')).toBe('true'));
  return el;
}
/** What typing does to the DOM, followed by the input event. */
async function type(el: HTMLElement, html: string, inputType = 'insertText') {
  el.innerHTML = html;
  await fireEvent.input(el, { inputType });
}
/** A part of the note UI by its stable selector (data-note): editor, toolbar, bold, italic, underline, strike, bullets. */
const note = (part: string) => document.querySelector(`[data-note="${part}"]`) as HTMLElement;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Tasks note editor', () => {
  it('is a labelled multi-line textbox, read-only (aria-busy) until the note has loaded', async () => {
    let release!: () => void;
    vi.spyOn(api, 'getNote').mockImplementation(
      () => new Promise((res) => (release = () => res({ html: '<p>stored</p>', updatedAt: 1 }))),
    );
    render(TasksNote);
    const el = await screen.findByRole('textbox', { name: 'Tasks note' });
    expect(el.getAttribute('aria-multiline')).toBe('true');
    expect(el.getAttribute('spellcheck')).toBe('false');
    expect(el.getAttribute('contenteditable')).toBe('false');
    expect(el.getAttribute('aria-busy')).toBe('true');
    expect(note('bold')).toHaveProperty('disabled', true);
    await waitFor(() => expect(release).toBeTypeOf('function'));
    release();
    await waitFor(() => expect(el.getAttribute('contenteditable')).toBe('true'));
    expect(el.getAttribute('aria-busy')).toBe('false');
    expect(el.innerHTML).toBe('<p>stored</p>');
  });

  it('marks the editor data-empty while there is no visible text, and never rewrites its content', async () => {
    render(TasksNote);
    const el = await editor();
    expect(el.hasAttribute('data-empty')).toBe(true);
    expect(el.getAttribute('data-placeholder')).toBe('Type your tasks and notes here…');
    await type(el, '<p>hi</p>');
    expect(el.hasAttribute('data-empty')).toBe(false);
    // Deleting everything leaves a stray <br>/<p> in a real browser: the placeholder comes back, the DOM is left alone.
    await type(el, '<p><br></p>', 'deleteContentBackward');
    expect(el.hasAttribute('data-empty')).toBe(true);
    expect(el.innerHTML).toBe('<p><br></p>');
    // A bulleted note that was deleted, and a note of only NBSP/spaces, count as empty too.
    await type(el, '<ul><li>a</li></ul>');
    expect(el.hasAttribute('data-empty')).toBe(false);
    await type(el, '<ul><li><br></li></ul>', 'deleteContentBackward');
    expect(el.hasAttribute('data-empty')).toBe(true);
    expect(el.querySelector('li')).not.toBeNull();
    await type(el, '<p>\u00a0 </p>');
    expect(el.hasAttribute('data-empty')).toBe(true);
  });

  it('loads a stored note with text: no placeholder; a stored blank note: placeholder', async () => {
    await api.setNote('<p>stored</p>');
    const first = render(TasksNote);
    const el = await editor();
    expect(el.hasAttribute('data-empty')).toBe(false);
    first.unmount();
    await api.setNote('');
    render(TasksNote);
    expect((await editor()).hasAttribute('data-empty')).toBe(true);
  });

  it('paste inserts plain text only', async () => {
    render(TasksNote);
    const el = await editor();
    const clipboardData = {
      getData: (t: string) => (t === 'text/plain' ? 'plain\r\ntext' : '<b onclick="x()">rich</b>'),
    };
    const notPrevented = await fireEvent.paste(el, { clipboardData });
    expect(notPrevented).toBe(false); // default paste was cancelled
    expect(exec).toHaveBeenCalledWith('insertText', false, 'plain\ntext');
    expect(exec).not.toHaveBeenCalledWith('insertHTML', expect.anything(), expect.anything());
  });

  it('drop inserts plain text only', async () => {
    render(TasksNote);
    const el = await editor();
    const dataTransfer = { getData: (t: string) => (t === 'text/plain' ? 'dropped' : '<i>x</i>') };
    expect(await fireEvent.drop(el, { dataTransfer })).toBe(false);
    expect(exec).toHaveBeenCalledWith('insertText', false, 'dropped');
  });

  it('Ctrl+Shift+X strikes through and Ctrl+Shift+L makes bullets, replacing the browser default', async () => {
    render(TasksNote);
    const el = await editor();
    expect(await fireEvent.keyDown(el, { key: 'X', ctrlKey: true, shiftKey: true })).toBe(false);
    expect(exec).toHaveBeenLastCalledWith('strikeThrough');
    expect(await fireEvent.keyDown(el, { key: 'l', ctrlKey: true, shiftKey: true })).toBe(false);
    expect(exec).toHaveBeenLastCalledWith('insertUnorderedList');
    exec.mockClear();
    // Ctrl+B/I/U and plain typing are left to the browser.
    expect(await fireEvent.keyDown(el, { key: 'b', ctrlKey: true })).toBe(true);
    expect(await fireEvent.keyDown(el, { key: 'x', ctrlKey: true })).toBe(true);
    expect(exec).not.toHaveBeenCalled();
  });

  it('shortcuts follow the physical key: a Korean layout (key ㅌ / ㅣ, code KeyX / KeyL) still works', async () => {
    render(TasksNote);
    const el = await editor();
    expect(
      await fireEvent.keyDown(el, { key: 'ㅌ', code: 'KeyX', ctrlKey: true, shiftKey: true }),
    ).toBe(false);
    expect(exec).toHaveBeenLastCalledWith('strikeThrough');
    expect(
      await fireEvent.keyDown(el, { key: 'ㅣ', code: 'KeyL', ctrlKey: true, shiftKey: true }),
    ).toBe(false);
    expect(exec).toHaveBeenLastCalledWith('insertUnorderedList');
    exec.mockClear();
    // The Command key counts like Ctrl; Alt, or no Shift, does not.
    expect(
      await fireEvent.keyDown(el, { key: 'x', code: 'KeyX', metaKey: true, shiftKey: true }),
    ).toBe(false);
    expect(exec).toHaveBeenLastCalledWith('strikeThrough');
    exec.mockClear();
    await fireEvent.keyDown(el, { key: 'x', code: 'KeyX', ctrlKey: true });
    await fireEvent.keyDown(el, {
      key: 'x',
      code: 'KeyX',
      ctrlKey: true,
      shiftKey: true,
      altKey: true,
    });
    expect(exec).not.toHaveBeenCalled();
  });

  it('ignores the shortcuts while an IME is composing', async () => {
    render(TasksNote);
    const el = await editor();
    expect(
      await fireEvent.keyDown(el, {
        key: 'ㅌ',
        code: 'KeyX',
        ctrlKey: true,
        shiftKey: true,
        isComposing: true,
      }),
    ).toBe(true); // not cancelled
    expect(
      await fireEvent.keyDown(el, {
        key: 'Process',
        code: 'KeyL',
        ctrlKey: true,
        shiftKey: true,
        keyCode: 229,
      }),
    ).toBe(true);
    expect(exec).not.toHaveBeenCalledWith('strikeThrough');
    expect(exec).not.toHaveBeenCalledWith('insertUnorderedList');
  });

  it('Ctrl+B, Ctrl+I and Ctrl+U are left to the browser', async () => {
    render(TasksNote);
    const el = await editor();
    exec.mockClear();
    for (const [key, code] of [
      ['b', 'KeyB'],
      ['i', 'KeyI'],
      ['u', 'KeyU'],
    ]) {
      expect(await fireEvent.keyDown(el, { key, code, ctrlKey: true })).toBe(true);
    }
    expect(exec).not.toHaveBeenCalled();
  });

  it('an IME composition never has its content replaced while the autosave pause runs out', async () => {
    render(TasksNote);
    const el = await editor();
    el.innerHTML = '한';
    const before = el.firstChild;
    await fireEvent.compositionStart(el);
    await fireEvent.input(el, { inputType: 'insertCompositionText', isComposing: true });
    await wait(700); // longer than the autosave pause
    expect(el.firstChild).toBe(before); // the very same node: nothing was replaced
    expect(el.innerHTML).toBe('한');
    await fireEvent.compositionEnd(el);
  });

  it('sets <p> as the paragraph separator once the editor is mounted', async () => {
    render(TasksNote);
    await editor();
    expect(exec).toHaveBeenCalledWith('defaultParagraphSeparator', false, 'p');
  });
});

describe('formatting toolbar', () => {
  it('has the five buttons with the mockup labels, in a labelled toolbar', async () => {
    render(TasksNote);
    await editor();
    expect(screen.getByRole('toolbar', { name: 'Text formatting' })).toBeTruthy();
    for (const name of [
      'Bold (Ctrl+B)',
      'Italic (Ctrl+I)',
      'Underline (Ctrl+U)',
      'Strikethrough (Ctrl+Shift+X)',
      'Bullet list (Ctrl+Shift+L)',
    ]) {
      const b = screen.getByRole('button', { name });
      expect(b.getAttribute('title')).toBe(name);
      expect(b.getAttribute('aria-pressed')).toBe('false');
    }
  });

  it('the buttons keep the selection (mousedown is cancelled) and run execCommand on click', async () => {
    render(TasksNote);
    await editor();
    const commands: [string, string][] = [
      ['note-bold', 'bold'],
      ['note-italic', 'italic'],
      ['note-underline', 'underline'],
      ['note-strike', 'strikeThrough'],
      ['note-bullets', 'insertUnorderedList'],
    ];
    for (const [id, command] of commands) {
      const button = note(id.replace('note-', ''));
      expect(await fireEvent.mouseDown(button)).toBe(false);
      await fireEvent.click(button);
      expect(exec).toHaveBeenLastCalledWith(command);
    }
  });

  it('shows the pressed state from the selection, and only listens while the editor has focus', async () => {
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    const active = new Set<string>();
    (document as unknown as { queryCommandState: unknown }).queryCommandState = (c: string) =>
      active.has(c);
    render(TasksNote);
    const el = await editor();
    expect(add.mock.calls.filter((c) => c[0] === 'selectionchange')).toHaveLength(0);
    await fireEvent.focus(el);
    expect(add.mock.calls.filter((c) => c[0] === 'selectionchange')).toHaveLength(1);
    active.add('bold');
    document.dispatchEvent(new Event('selectionchange'));
    await waitFor(() => expect(note('bold').getAttribute('aria-pressed')).toBe('true'));
    expect(note('italic').getAttribute('aria-pressed')).toBe('false');
    await fireEvent.blur(el);
    expect(remove.mock.calls.filter((c) => c[0] === 'selectionchange')).toHaveLength(1);
    await waitFor(() => expect(note('bold').getAttribute('aria-pressed')).toBe('false'));
    delete (document as unknown as { queryCommandState?: unknown }).queryCommandState;
  });
});

describe('saving', () => {
  it('saves 500 ms after typing stops, once, and not again when nothing changed', async () => {
    const save = vi.spyOn(api, 'setNote');
    render(TasksNote);
    const el = await editor();
    await type(el, '<p>a</p>');
    await type(el, '<p>ab</p>');
    expect(save).not.toHaveBeenCalled();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1), { timeout: 1500 });
    expect(save).toHaveBeenCalledWith('<p>ab</p>');
    await fireEvent.blur(el);
    await wait(50);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('saves at once when the editor loses focus', async () => {
    const save = vi.spyOn(api, 'setNote');
    render(TasksNote);
    const el = await editor();
    await type(el, '<p>blur me</p>');
    await fireEvent.blur(el);
    await waitFor(() => expect(save).toHaveBeenCalledWith('<p>blur me</p>'));
  });

  it('saves on pagehide', async () => {
    const save = vi.spyOn(api, 'setNote');
    render(TasksNote);
    const el = await editor();
    await type(el, '<p>bye</p>');
    window.dispatchEvent(new Event('pagehide'));
    await waitFor(() => expect(save).toHaveBeenCalledWith('<p>bye</p>'));
  });

  it('saves what is pending when the widget goes away (collapse by another route)', async () => {
    const save = vi.spyOn(api, 'setNote');
    const view = render(TasksNote);
    const el = await editor();
    await type(el, '<p>pending</p>');
    view.unmount();
    await waitFor(() => expect(save).toHaveBeenCalledWith('<p>pending</p>'));
  });

  it('a failed save shows a toast and the next edit tries again', async () => {
    const save = vi
      .spyOn(api, 'setNote')
      .mockRejectedValueOnce({ kind: 'unavailable', message: 'The database is busy.' });
    render(TasksNote);
    const el = await editor();
    await type(el, '<p>one</p>');
    await fireEvent.blur(el);
    await waitFor(() =>
      expect(toasts.items.map((t) => t.message)).toContain(
        'The note could not be saved. The database is busy.',
      ),
    );
    expect(toasts.items[0].tone).toBe('error');
    await type(el, '<p>one two</p>');
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2), { timeout: 1500 });
    expect(save).toHaveBeenLastCalledWith('<p>one two</p>');
  });

  it('never saves an empty editor over the stored note when the first load failed', async () => {
    vi.spyOn(api, 'getNote').mockRejectedValue({ kind: 'unavailable', message: 'opening' });
    const save = vi.spyOn(api, 'setNote');
    render(TasksNote);
    const el = await screen.findByRole('textbox', { name: 'Tasks note' });
    await fireEvent.blur(el);
    window.dispatchEvent(new Event('pagehide'));
    await wait(50);
    expect(save).not.toHaveBeenCalled();
    expect(el.getAttribute('contenteditable')).toBe('false');
  });

  it('retries the first load when the core reports events-changed (database ready)', async () => {
    let changed: (() => void) | undefined;
    vi.spyOn(api, 'onEventsChanged').mockImplementation(async (h) => {
      changed = h;
      return () => {};
    });
    const get = vi
      .spyOn(api, 'getNote')
      .mockRejectedValueOnce({ kind: 'unavailable', message: 'opening' })
      .mockResolvedValue({ html: '<p>after</p>', updatedAt: 1 });
    render(TasksNote);
    const el = await screen.findByRole('textbox', { name: 'Tasks note' });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    expect(el.getAttribute('contenteditable')).toBe('false');
    await waitFor(() => expect(changed).toBeDefined());
    changed!();
    await waitFor(() => expect(el.getAttribute('contenteditable')).toBe('true'));
    expect(el.innerHTML).toBe('<p>after</p>');
  });

  it('also retries by itself after about a second', async () => {
    const get = vi
      .spyOn(api, 'getNote')
      .mockRejectedValueOnce({ kind: 'unavailable', message: 'opening' })
      .mockResolvedValue({ html: 'late', updatedAt: 1 });
    render(TasksNote);
    const el = await screen.findByRole('textbox', { name: 'Tasks note' });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2), { timeout: 2500 });
    await waitFor(() => expect(el.getAttribute('contenteditable')).toBe('true'));
    expect(el.textContent).toBe('late');
  });
});

describe('flush-note from the core', () => {
  function capture() {
    const handlers: ((id: number) => void)[] = [];
    vi.spyOn(api, 'onFlushNote').mockImplementation(async (h) => {
      handlers.push(h);
      return () => {};
    });
    return handlers;
  }

  it('saves what is pending, then reports done with that request id', async () => {
    const handlers = capture();
    const done = vi.spyOn(api, 'noteFlushDone').mockResolvedValue();
    const save = vi.spyOn(api, 'setNote');
    const stop = await listenForNoteFlush();
    render(TasksNote);
    const el = await editor();
    await type(el, '<p>shutdown</p>');
    handlers[0](41);
    await waitFor(() => expect(done).toHaveBeenCalledWith(41, true));
    expect(save).toHaveBeenCalledWith('<p>shutdown</p>');
    stop();
  });

  it('reports done also when nothing was pending', async () => {
    const handlers = capture();
    const done = vi.spyOn(api, 'noteFlushDone').mockResolvedValue();
    const save = vi.spyOn(api, 'setNote');
    await listenForNoteFlush();
    render(TasksNote);
    await editor();
    handlers[0](7);
    await waitFor(() => expect(done).toHaveBeenCalledWith(7, true));
    expect(save).not.toHaveBeenCalled();
  });

  it('reports done also when the save fails, and also when there is no note on screen (the pill)', async () => {
    const handlers = capture();
    const done = vi.spyOn(api, 'noteFlushDone').mockResolvedValue();
    vi.spyOn(api, 'setNote').mockRejectedValue({ kind: 'unavailable', message: 'no' });
    await listenForNoteFlush();
    const view = render(TasksNote);
    const el = await editor();
    await type(el, '<p>x</p>');
    handlers[0](8);
    await waitFor(() => expect(done).toHaveBeenCalledWith(8, false)); // not saved: said so
    view.unmount();
    await wait(20);
    handlers[0](9);
    await waitFor(() => expect(done).toHaveBeenCalledWith(9, false)); // the text is still unsaved
  });

  it('is answered by the shell page and unsubscribed with it', async () => {
    const unlisten = vi.fn();
    const handlers: ((id: number) => void)[] = [];
    vi.spyOn(api, 'onFlushNote').mockImplementation(async (h) => {
      handlers.push(h);
      return unlisten;
    });
    const done = vi.spyOn(api, 'noteFlushDone').mockResolvedValue();
    const view = render(Shell);
    await editor();
    await waitFor(() => expect(handlers).toHaveLength(1));
    handlers[0](3);
    await waitFor(() => expect(done).toHaveBeenCalledWith(3, true));
    view.unmount();
    await waitFor(() => expect(unlisten).toHaveBeenCalled());
  });
});

describe('Hide', () => {
  it('waits for the note to be saved, then collapses', async () => {
    let finish!: () => void;
    vi.spyOn(api, 'setNote').mockImplementation(
      (html) => new Promise((res) => (finish = () => res({ html, updatedAt: 1 }))),
    );
    const collapse = vi.spyOn(api, 'collapse');
    render(Shell);
    const el = await editor();
    await type(el, '<p>keep me</p>');
    await fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    await wait(100);
    expect(collapse).not.toHaveBeenCalled();
    finish();
    await waitFor(() => expect(collapse).toHaveBeenCalledTimes(1));
  });

  it('stays in the widget, with a toast, when the save takes longer than 300 ms; a later click collapses', async () => {
    const real = api.setNote.bind(api);
    let finish!: () => void;
    const save = vi
      .spyOn(api, 'setNote')
      .mockImplementationOnce((html) => new Promise((res) => (finish = () => res(real(html)))));
    const collapse = vi.spyOn(api, 'collapse');
    render(Shell);
    const el = await editor();
    await type(el, '<p>slow</p>');
    await fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    await waitFor(
      () => expect(toasts.items.map((t) => t.message)).toContain('The note is not saved yet.'),
      { timeout: 1000 },
    );
    expect(collapse).not.toHaveBeenCalled();
    finish();
    await wait(20);
    await fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    await waitFor(() => expect(collapse).toHaveBeenCalledTimes(1));
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('stays in the widget when the save fails (the error toast is already shown)', async () => {
    vi.spyOn(api, 'setNote').mockRejectedValue({ kind: 'unavailable', message: 'Disk full.' });
    const collapse = vi.spyOn(api, 'collapse');
    render(Shell);
    const el = await editor();
    await type(el, '<p>cannot save</p>');
    await fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    await waitFor(() =>
      expect(toasts.items.map((t) => t.message)).toContain(
        'The note could not be saved. Disk full.',
      ),
    );
    await wait(100);
    expect(collapse).not.toHaveBeenCalled();
    expect(toasts.items.map((t) => t.message)).not.toContain('The note is not saved yet.');
    expect(el.textContent).toBe('cannot save'); // the text is still there
  });

  it('ignores a second click on Hide while the first is still waiting', async () => {
    const real = api.setNote.bind(api);
    let finish!: () => void;
    const save = vi
      .spyOn(api, 'setNote')
      .mockImplementation((html) => new Promise((res) => (finish = () => res(real(html)))));
    const collapse = vi.spyOn(api, 'collapse');
    render(Shell);
    const el = await editor();
    await type(el, '<p>twice</p>');
    const hide = screen.getByRole('button', { name: 'Hide' });
    await fireEvent.click(hide);
    await fireEvent.click(hide);
    await wait(50);
    finish();
    await waitFor(() => expect(collapse).toHaveBeenCalledTimes(1));
    await wait(100);
    expect(collapse).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('collapses at once when nothing is pending', async () => {
    const collapse = vi.spyOn(api, 'collapse');
    render(Shell);
    await editor();
    await fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    await waitFor(() => expect(collapse).toHaveBeenCalledTimes(1));
  });
});

describe('an editor that went away with an unsaved note', () => {
  it('the next editor shows that text (not the older stored note), and saves it again', async () => {
    await api.setNote('<p>old stored</p>');
    const save = vi
      .spyOn(api, 'setNote')
      .mockRejectedValueOnce({ kind: 'unavailable', message: 'busy' });
    const first = render(TasksNote);
    const el = await editor();
    await type(el, '<p>typed, not saved</p>');
    first.unmount(); // Alt+F4, a collapse by another route: the save fails
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const second = render(TasksNote);
    const el2 = await editor();
    expect(el2.innerHTML).toBe('<p>typed, not saved</p>');
    expect(el2.hasAttribute('data-empty')).toBe(false);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2), { timeout: 1500 });
    expect(save).toHaveBeenLastCalledWith('<p>typed, not saved</p>');
    expect((await api.getNote()).html).toBe('<p>typed, not saved</p>');
    // Saved now: a third editor just loads the stored note.
    second.unmount();
    await wait(20);
    render(TasksNote);
    expect((await editor()).innerHTML).toBe('<p>typed, not saved</p>');
  });

  it('opens that text even when the stored note cannot be read, and saves it when it can', async () => {
    const save = vi
      .spyOn(api, 'setNote')
      .mockRejectedValueOnce({ kind: 'unavailable', message: 'busy' });
    const first = render(TasksNote);
    const el = await editor();
    await type(el, '<p>kept</p>');
    first.unmount();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    vi.spyOn(api, 'getNote').mockRejectedValue({ kind: 'unavailable', message: 'opening' });
    render(TasksNote);
    const el2 = await editor();
    expect(el2.innerHTML).toBe('<p>kept</p>');
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2), { timeout: 1500 });
    expect(save).toHaveBeenLastCalledWith('<p>kept</p>');
  });
});

describe('loading problems', () => {
  it("waits for the previous editor's last save before it reads the note", async () => {
    const real = api.setNote.bind(api);
    let finish!: () => void;
    vi.spyOn(api, 'setNote').mockImplementationOnce(
      (html) => new Promise((res) => (finish = () => res(real(html)))),
    );
    const get = vi.spyOn(api, 'getNote');
    const first = render(TasksNote);
    const el = await editor();
    await type(el, '<p>latest</p>');
    get.mockClear();
    first.unmount();
    render(TasksNote);
    await wait(300);
    expect(get).not.toHaveBeenCalled(); // still waiting for the save
    finish();
    const el2 = await editor();
    expect(el2.innerHTML).toBe('<p>latest</p>'); // the saved text, not the stale one
    expect(get).toHaveBeenCalled();
  });

  it('stays read-only and tries again when the previous save is still unsettled after 2 s', async () => {
    const real = api.setNote.bind(api);
    let finish!: () => void;
    vi.spyOn(api, 'setNote').mockImplementationOnce(
      (html) => new Promise((res) => (finish = () => res(real(html)))),
    );
    const first = render(TasksNote);
    const el = await editor();
    await type(el, '<p>slowest</p>');
    first.unmount();
    render(TasksNote);
    const el2 = await screen.findByRole('textbox', { name: 'Tasks note' });
    await wait(2300);
    expect(el2.getAttribute('contenteditable')).toBe('false'); // no stale data loaded
    expect(el2.innerHTML).toBe('');
    finish();
    await waitFor(() => expect(el2.getAttribute('contenteditable')).toBe('true'), {
      timeout: 2500,
    });
    expect(el2.innerHTML).toBe('<p>slowest</p>');
  }, 10000);

  it('after the retries fail it shows a toast once, and a click or focus tries again (at most every 2 s)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const get = vi
      .spyOn(api, 'getNote')
      .mockRejectedValue({ kind: 'unavailable', message: 'opening' });
    render(TasksNote);
    const el = screen.getByRole('textbox', { name: 'Tasks note' });
    await vi.advanceTimersByTimeAsync(8000); // attempts at 0, 1, 3 and 7 s
    expect(get).toHaveBeenCalledTimes(4);
    const failed = () =>
      toasts.items
        .map((t) => t.message)
        .filter((m) => m.startsWith('The note could not be loaded'));
    expect(failed()).toEqual([
      'The note could not be loaded. It will try again when you click it.',
    ]);
    // Too soon after the last attempt: ignored.
    await fireEvent.pointerDown(el);
    expect(get).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(2100);
    await fireEvent.pointerDown(el);
    await vi.advanceTimersByTimeAsync(0);
    expect(get).toHaveBeenCalledTimes(5);
    await fireEvent.pointerDown(el); // within 2 s again
    expect(get).toHaveBeenCalledTimes(5);
    expect(failed()).toHaveLength(1); // failing again adds no second toast
    // A focus that finds the database ready loads the note.
    get.mockResolvedValue({ html: '<p>finally</p>', updatedAt: 1 });
    await vi.advanceTimersByTimeAsync(2100);
    await fireEvent.focus(el);
    await vi.advanceTimersByTimeAsync(0);
    expect(el.getAttribute('contenteditable')).toBe('true');
    expect(el.innerHTML).toBe('<p>finally</p>');
  });
});
