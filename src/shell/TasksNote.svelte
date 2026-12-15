<script lang="ts">
  // The Tasks note (BUILD_V1.md 4.10): a contenteditable panel with a formatting toolbar. The note is loaded once;
  // after that the page never sets its content again (that would break undo). Loading, saving and flushing live in
  // src/lib/note/.
  import { onDestroy, onMount } from 'svelte';
  import { isNoteEmpty } from '../lib/note/dom';
  import { startNoteSession, type NoteSession } from '../lib/note/session';

  const PLACEHOLDER = 'Type your tasks and notes here…';

  let editor: HTMLDivElement;
  let session: NoteSession | undefined;
  let ready = $state(false);
  /** No visible text: shows the placeholder (an attribute only; the editor's content is never rewritten). */
  let empty = $state(true);
  let bold = $state(false);
  let italic = $state(false);
  let underline = $state(false);
  let strike = $state(false);
  let bullets = $state(false);

  onMount(() => {
    try {
      document.execCommand('defaultParagraphSeparator', false, 'p');
    } catch {
      /* not available: lines stay divs, which the sanitiser turns into paragraphs */
    }
    session = startNoteSession(editor, (r) => {
      ready = r;
      updateEmpty();
    });
  });
  onDestroy(() => {
    document.removeEventListener('selectionchange', refresh);
    session?.destroy();
  });

  function queryState(command: string): boolean {
    try {
      return (
        typeof document.queryCommandState === 'function' && document.queryCommandState(command)
      );
    } catch {
      return false;
    }
  }
  /** Pressed look of the toolbar buttons. Runs only while the editor has focus. */
  function refresh() {
    bold = queryState('bold');
    italic = queryState('italic');
    underline = queryState('underline');
    strike = queryState('strikeThrough');
    bullets = queryState('insertUnorderedList');
  }
  function onfocus() {
    session?.retryLoad();
    document.addEventListener('selectionchange', refresh);
    refresh();
  }
  function onblur() {
    document.removeEventListener('selectionchange', refresh);
    bold = italic = underline = strike = bullets = false;
    void session?.flush();
  }

  function updateEmpty() {
    empty = isNoteEmpty(editor);
  }

  const LINE_BREAKS = new Set(['p', 'ul', 'ol', 'li', 'br']);
  /** The caret as a number of characters from the start of its line (its p or li, or the bare run of text). */
  function caretInLine(): number | null {
    const sel = getSelection();
    if (!sel || !sel.isCollapsed || !sel.anchorNode || !editor.contains(sel.anchorNode))
      return null;
    const node = sel.anchorNode;
    if (node === editor) return null; // between lines: nothing to restore
    const block = (
      node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element)
    )?.closest('p, li');
    const range = document.createRange();
    if (block && editor.contains(block)) {
      range.setStart(block, 0);
    } else {
      // A line of bare text and inline tags: it starts after the previous block or <br>.
      let first: Node = node;
      while (first.parentNode && first.parentNode !== editor) first = first.parentNode;
      while (
        first.previousSibling &&
        !LINE_BREAKS.has(first.previousSibling.nodeName.toLowerCase())
      )
        first = first.previousSibling;
      range.setStartBefore(first);
    }
    range.setEnd(node, sel.anchorOffset);
    return range.toString().length;
  }
  /** Puts the caret `chars` characters into the line that now holds the caret (after a command moved it). */
  function restoreCaret(chars: number) {
    const sel = getSelection();
    const at = sel?.anchorNode;
    if (!sel || !at || !editor.contains(at)) return;
    const block = (at.nodeType === Node.TEXT_NODE ? at.parentElement : (at as Element))?.closest(
      'li, p',
    );
    if (!block || !editor.contains(block)) return;
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let left = chars;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const size = n.textContent!.length;
      if (left <= size) {
        sel.collapse(n, left);
        return;
      }
      left -= size;
    }
    sel.collapse(block, block.childNodes.length); // past the end of the text: the end of the item
  }

  function run(command: string) {
    if (!ready) return;
    if (document.activeElement !== editor) editor.focus();
    // Chromium moves the caret to the start of the line when a list is made from it; put it back where it was.
    const chars = command === 'insertUnorderedList' ? caretInLine() : null;
    document.execCommand(command);
    if (chars !== null) restoreCaret(chars);
    refresh();
  }

  function oninput() {
    updateEmpty(); // an attribute on the editor only: the content is the browser's (undo, IME) until it is saved
    session?.edited();
  }

  function onkeydown(e: KeyboardEvent) {
    // Not while an IME is composing (Korean, Japanese, Chinese): those keys belong to the composition.
    if (e.isComposing || e.keyCode === 229) return;
    if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey) return;
    // The physical key (e.code): with a Korean layout the letter on KeyX is 'ㅌ'. Without a code, fall back to the letter.
    const key = e.code ? e.code : `Key${e.key.toUpperCase()}`;
    if (key === 'KeyX') {
      e.preventDefault();
      run('strikeThrough');
    } else if (key === 'KeyL') {
      e.preventDefault();
      run('insertUnorderedList');
    }
  }

  function insertPlain(text: string) {
    if (!ready || !text) return;
    document.execCommand('insertText', false, text.replace(/\r\n?/g, '\n'));
  }
  function onpaste(e: ClipboardEvent) {
    e.preventDefault(); // plain text only: no markup, no images
    insertPlain(e.clipboardData?.getData('text/plain') ?? '');
  }
  function ondrop(e: DragEvent) {
    e.preventDefault();
    const text = e.dataTransfer?.getData('text/plain') ?? '';
    const at = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    if (at && text) {
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(at);
    }
    insertPlain(text);
  }

  // Keep the selection in the editor when a toolbar button is pressed.
  const keepSelection = (e: MouseEvent) => e.preventDefault();
</script>

<svelte:window onpagehide={() => void session?.flush()} />

<div class="panel">
  <div
    bind:this={editor}
    class="editor"
    data-note="editor"
    data-placeholder={PLACEHOLDER}
    data-empty={empty ? '' : undefined}
    contenteditable={ready ? 'true' : 'false'}
    aria-busy={!ready}
    spellcheck="false"
    role="textbox"
    tabindex={ready ? 0 : -1}
    aria-multiline="true"
    aria-label="Tasks note"
    {onfocus}
    onpointerdown={() => session?.retryLoad()}
    {onblur}
    {oninput}
    {onkeydown}
    {onpaste}
    {ondrop}
    onkeyup={() => ready && refresh()}
  ></div>
  <div class="toolbar" role="toolbar" aria-label="Text formatting" data-note="toolbar">
    <button
      type="button"
      class="tb bold"
      data-note="bold"
      aria-label="Bold (Ctrl+B)"
      title="Bold (Ctrl+B)"
      aria-pressed={bold}
      disabled={!ready}
      onmousedown={keepSelection}
      onclick={() => run('bold')}
    >
      B
    </button>
    <button
      type="button"
      class="tb italic"
      data-note="italic"
      aria-label="Italic (Ctrl+I)"
      title="Italic (Ctrl+I)"
      aria-pressed={italic}
      disabled={!ready}
      onmousedown={keepSelection}
      onclick={() => run('italic')}
    >
      I
    </button>
    <button
      type="button"
      class="tb under"
      data-note="underline"
      aria-label="Underline (Ctrl+U)"
      title="Underline (Ctrl+U)"
      aria-pressed={underline}
      disabled={!ready}
      onmousedown={keepSelection}
      onclick={() => run('underline')}
    >
      U
    </button>
    <button
      type="button"
      class="tb strike"
      data-note="strike"
      aria-label="Strikethrough (Ctrl+Shift+X)"
      title="Strikethrough (Ctrl+Shift+X)"
      aria-pressed={strike}
      disabled={!ready}
      onmousedown={keepSelection}
      onclick={() => run('strikeThrough')}
    >
      ab
    </button>
    <button
      type="button"
      class="tb"
      data-note="bullets"
      aria-label="Bullet list (Ctrl+Shift+L)"
      title="Bullet list (Ctrl+Shift+L)"
      aria-pressed={bullets}
      disabled={!ready}
      onmousedown={keepSelection}
      onclick={() => run('insertUnorderedList')}
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        aria-hidden="true"
      >
        <circle cx="4.5" cy="6" r="1" fill="currentColor"></circle>
        <circle cx="4.5" cy="12" r="1" fill="currentColor"></circle>
        <circle cx="4.5" cy="18" r="1" fill="currentColor"></circle>
        <path d="M9 6h11M9 12h11M9 18h11"></path>
      </svg>
    </button>
  </div>
</div>

<style>
  .panel {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border-radius: 18px;
    overflow: hidden;
    background: rgba(var(--ink), 0.07);
    border: 1px solid rgba(var(--ink), 0.14);
  }
  .editor {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 12px 14px;
    font-size: 14px;
    line-height: 1.5;
    color: var(--fg);
    outline: none;
  }
  /* The caret is the focus mark here; a ring inside the clipped panel would only be cut off. */
  .editor:focus,
  .editor:focus-visible {
    outline: none;
  }
  /* Placeholder: only while there is no visible text (data-empty, set from the text, never by rewriting the DOM).
     A zero-height float keeps the caret at the start. */
  .editor[data-empty]::before {
    content: attr(data-placeholder);
    float: left;
    height: 0;
    white-space: nowrap;
    color: rgba(var(--ink), 0.5);
    pointer-events: none;
  }
  /* An empty bullet: start the placeholder at the item's text, not on the bullet. */
  .editor[data-empty]:has(:global(ul), :global(ol))::before {
    margin-left: 20px;
  }
  .editor :global(p) {
    margin: 0 0 4px;
  }
  .editor :global(ul),
  .editor :global(ol) {
    margin: 0 0 12px;
    padding-left: 20px;
  }
  .editor :global(li) {
    margin: 1px 0;
  }
  .editor :global(u) {
    text-underline-offset: 3px;
  }
  /* Dimmed without `color`: Chromium copies the computed colour of a struck run as a typing style
     (<font color=...>) when the text is deleted and typed again; the fill colour is not copied. */
  .editor :global(s),
  .editor :global(strike) {
    -webkit-text-fill-color: rgba(var(--ink), 0.6);
    text-decoration-color: rgba(var(--ink), 0.6);
  }

  .toolbar {
    flex: none;
    display: flex;
    gap: 2px;
    padding: 6px;
    border-top: 1px solid rgba(var(--ink), 0.14);
    background: rgba(var(--ink), 0.04);
  }
  .tb {
    width: 44px;
    height: 36px;
    padding: 0;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: inherit;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background 0.2s;
  }
  /* 4.2: keyboard focus shows a 2px ring; the offset is negative so the clipped panel does not cut it. */
  .tb:focus-visible {
    outline: 2px solid rgba(var(--ink), 0.75);
    outline-offset: -2px;
  }
  .tb:hover:not(:disabled) {
    background: rgba(var(--ink), 0.16);
  }
  .tb[aria-pressed='true'] {
    background: rgba(var(--ink), 0.18);
  }
  .tb[aria-pressed='true']:hover:not(:disabled) {
    background: rgba(var(--ink), 0.22);
  }
  .tb:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .bold {
    font-size: 16px;
    font-weight: 800;
  }
  .italic {
    font-size: 17px;
    font-style: italic;
    font-family: Georgia, serif;
  }
  .under {
    font-size: 16px;
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .strike {
    font-size: 15px;
    text-decoration: line-through;
  }
</style>
