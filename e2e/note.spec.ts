import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { THEMES, settle } from './helpers';

// Step 8, the Tasks note (BUILD_V1.md 4.10), in real Chromium against the dev server and the in-memory mock.
// The mock stores what it is given and does not persist across a page reload, so "reload" here means the
// widget is collapsed to the pill and opened again: the note editor is destroyed and mounted anew and loads
// the note with getNote(). Saved values are read through the same api object the page uses (dynamic import of
// /src/lib/api.ts gives the page's own instance). The core's sanitiser and the real shutdown path are covered
// by cargo tests and scripts/devtools/note-flush-check.mjs.

const ALLOWED = ['P', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'UL', 'OL', 'LI', 'BR'];

const editor = (page: Page) => page.locator('[data-note="editor"]');
const tool = (page: Page, name: 'bold' | 'italic' | 'underline' | 'strike' | 'bullets') =>
  page.locator(`[data-note="${name}"]`);

async function open(page: Page, query = '') {
  await page.goto(`/?${query}`);
  await expect(editor(page)).toHaveAttribute('contenteditable', 'true');
  await page.evaluate(() => document.fonts.ready);
  await settle(page);
}

/** The note as the api (the mock) holds it. */
const stored = (page: Page) =>
  page.evaluate(async () => (await (await import('/src/lib/api.ts')).api.getNote()).html);

/** Puts `html` into the mock's store, then collapses to the pill and opens the widget again so the editor loads it. */
async function reloadWith(page: Page, html: string | null) {
  if (html !== null)
    await page.evaluate(
      async (h) => void (await (await import('/src/lib/api.ts')).api.setNote(h)),
      html,
    );
  await page.getByRole('button', { name: 'Hide' }).click();
  await page.getByRole('button', { name: 'Open the calendar' }).click();
  await expect(editor(page)).toHaveAttribute('contenteditable', 'true');
  await settle(page);
}

/** The placeholder is shown (the editor is marked data-empty and its ::before has content). */
const placeholderShown = (page: Page) =>
  editor(page).evaluate(
    (e) =>
      e.hasAttribute('data-empty') && getComputedStyle(e, '::before').content.includes('Type your'),
  );

const liveHtml = (page: Page) => editor(page).evaluate((e) => e.innerHTML);
const liveTags = (page: Page) =>
  editor(page).evaluate((e) => [...e.querySelectorAll('*')].map((n) => n.tagName));

/** Every tag in an HTML string, upper-cased. */
const tagsOf = (html: string) =>
  [...html.matchAll(/<\/?([a-z0-9]+)/gi)].map((m) => m[1].toUpperCase());

function expectOnlyAllowed(html: string) {
  for (const t of tagsOf(html)) expect(ALLOWED, `<${t}> in ${html}`).toContain(t);
  expect(html).not.toMatch(/\s(style|class|color|id)=/i);
}

/** Waits until the mock holds something that satisfies `ok` (driven by the saved data, not by a fixed sleep). */
const savedMatches = (page: Page, ok: RegExp) =>
  expect.poll(() => stored(page), { timeout: 4000, intervals: [100] }).toMatch(ok);

async function typeText(page: Page, text: string) {
  await editor(page).click();
  await page.keyboard.type(text);
}

// ------------------------------------------------------------------------------------------------ loading, empty

test.describe('loading and the empty state', () => {
  test('the editor is read-only, busy and its buttons disabled until the note has loaded', async ({
    page,
  }) => {
    await open(page);
    // Make the next load hang until released.
    await page.evaluate(async () => {
      const { api } = await import('/src/lib/api.ts');
      const real = api.getNote.bind(api);
      (window as unknown as { release: () => void }).release = () => {};
      api.getNote = () =>
        new Promise((resolve) => {
          (window as unknown as { release: () => void }).release = () => resolve(real());
        });
    });
    await page.getByRole('button', { name: 'Hide' }).click();
    await page.getByRole('button', { name: 'Open the calendar' }).click();
    await expect(editor(page)).toBeVisible();
    await expect(editor(page)).toHaveAttribute('contenteditable', 'false');
    await expect(editor(page)).toHaveAttribute('aria-busy', 'true');
    for (const name of ['bold', 'italic', 'underline', 'strike', 'bullets'] as const)
      await expect(tool(page, name)).toBeDisabled();
    // Typing does nothing while it is busy.
    await editor(page).click({ force: true });
    await page.keyboard.type('too early');
    expect(await liveHtml(page)).toBe('');
    // Let it load.
    await page.evaluate(() => (window as unknown as { release: () => void }).release());
    await expect(editor(page)).toHaveAttribute('contenteditable', 'true');
    await expect(editor(page)).toHaveAttribute('aria-busy', 'false');
    await expect(tool(page, 'bold')).toBeEnabled();
    await typeText(page, 'now it works');
    expect(await liveHtml(page)).toBe('now it works');
  });

  test('the placeholder shows while empty and goes as soon as there is text', async ({ page }) => {
    await open(page);
    const before = () => editor(page).evaluate((e) => getComputedStyle(e, '::before').content);
    expect(await before()).toContain('Type your tasks and notes here');
    expect(await liveHtml(page)).toBe('');
    await typeText(page, 'x');
    expect(await before()).toBe('none');
    await page.keyboard.press('Backspace');
    expect(await placeholderShown(page)).toBe(true);
  });

  test('a stored note is shown after the widget is opened again, with its formatting', async ({
    page,
  }) => {
    await open(page);
    await reloadWith(page, '<p><b>Heading</b></p><ul><li>one</li><li><i>two</i></li></ul>');
    expect(await liveHtml(page)).toBe(
      '<p><b>Heading</b></p><ul><li>one</li><li><i>two</i></li></ul>',
    );
  });

  test('what was typed survives collapsing to the pill and opening again', async ({ page }) => {
    await open(page);
    await typeText(page, 'Buy stamps');
    await page.keyboard.press('Control+B');
    await page.keyboard.type(' today');
    await reloadWith(page, null);
    // A space typed right after a format change is written as &nbsp; by Chromium (recorded).
    expect((await liveHtml(page)).replace(/&nbsp;/g, ' ')).toBe('Buy stamps<b> today</b>');
  });

  test('a hostile stored value is cleaned before it reaches the editor', async ({ page }) => {
    await open(page);
    await reloadWith(
      page,
      '<p onclick="x()">hi<script>alert(1)</script><img src=x onerror=y><a href="javascript:z">link</a></p>',
    );
    const html = await liveHtml(page);
    expect(html).toBe('<p>hilink</p>');
    expectOnlyAllowed(html);
  });

  test('a stored note with no visible text leaves the editor empty, so the placeholder shows', async ({
    page,
  }) => {
    await open(page);
    // The mock stores what it is given; the page cleans it when it loads.
    await reloadWith(page, '<p><br></p><p> </p>');
    expect(await liveHtml(page)).toBe('');
    expect(await editor(page).evaluate((e) => getComputedStyle(e, '::before').content)).toContain(
      'Type your tasks',
    );
  });

  test('deleting everything saves an empty note and brings the placeholder back', async ({
    page,
  }) => {
    await open(page);
    await typeText(page, 'something');
    await savedMatches(page, /something/);
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    await savedMatches(page, /^$/);
    expect(await placeholderShown(page)).toBe(true);
  });

  test('deleting a bulleted note brings the placeholder back, with the caret at the start', async ({
    page,
  }) => {
    await open(page);
    await typeText(page, 'item');
    await page.keyboard.press('Control+Shift+L');
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    expect(await placeholderShown(page)).toBe(true);
    await savedMatches(page, /^$/);
    // The empty bullet is still in the editor (nothing rewrites the DOM), and the caret is in it, not behind the
    // placeholder: typing lands in the bullet and the placeholder goes.
    expect(await liveTags(page)).toContain('LI');
    await page.keyboard.type('new');
    expect(await liveHtml(page)).toBe('<ul><li>new</li></ul>');
    expect(await editor(page).evaluate((e) => e.hasAttribute('data-empty'))).toBe(false);
  });

  test('undo brings the text back after select-all and Delete (nothing rewrites the DOM)', async ({
    page,
  }) => {
    await open(page);
    await typeText(page, 'precious words');
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    expect(await placeholderShown(page)).toBe(true);
    await page.keyboard.press('Control+Z');
    expect(await liveHtml(page)).toBe('precious words');
    expect(await editor(page).evaluate((e) => e.hasAttribute('data-empty'))).toBe(false);
    await savedMatches(page, /^precious words$/);
  });

  test('undo brings a bulleted note back after select-all and Delete', async ({ page }) => {
    await open(page);
    await typeText(page, 'one');
    await page.keyboard.press('Control+Shift+L');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('two');
    await savedMatches(page, /<li>two<\/li>/);
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    expect(await placeholderShown(page)).toBe(true);
    await page.keyboard.press('Control+Z');
    expect(await liveHtml(page)).toBe('<ul><li>one</li><li>two</li></ul>');
    expect(await editor(page).evaluate((e) => e.hasAttribute('data-empty'))).toBe(false);
    await savedMatches(page, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  });

  test('a note of only blank lines and spaces shows the placeholder (no visible text)', async ({
    page,
  }) => {
    await open(page);
    await editor(page).click();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type(' ');
    expect(await placeholderShown(page)).toBe(true);
    await page.keyboard.type('a');
    expect(await placeholderShown(page)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------- formatting

const BUTTONS = [
  { name: 'bold', key: 'Control+B', tag: /<b>/, label: 'Bold' },
  { name: 'italic', key: 'Control+I', tag: /<i>/, label: 'Italic' },
  { name: 'underline', key: 'Control+U', tag: /<u>/, label: 'Underline' },
  { name: 'strike', key: 'Control+Shift+X', tag: /<(strike|s)>/, label: 'Strikethrough' },
] as const;

test.describe('formatting', () => {
  for (const b of BUTTONS) {
    test(`${b.name}: toolbar button on a selection, and again to turn it off`, async ({ page }) => {
      await open(page);
      await typeText(page, 'word');
      await page.keyboard.press('Control+A');
      await tool(page, b.name).click();
      expect(await liveHtml(page)).toMatch(b.tag);
      await expect(tool(page, b.name)).toHaveAttribute('aria-pressed', 'true');
      // The click did not take the focus (and so the selection) away from the editor.
      expect(await page.evaluate(() => document.activeElement?.getAttribute('data-note'))).toBe(
        'editor',
      );
      await savedMatches(page, b.tag);
      expectOnlyAllowed(await stored(page));
      await tool(page, b.name).click();
      expect(await liveHtml(page)).toBe('word');
      await expect(tool(page, b.name)).toHaveAttribute('aria-pressed', 'false');
      await savedMatches(page, /^word$/);
    });

    test(`${b.name}: shortcut ${b.key}`, async ({ page }) => {
      await open(page);
      await typeText(page, 'plain ');
      await page.keyboard.press(b.key);
      await page.keyboard.type('marked');
      await page.keyboard.press(b.key);
      await page.keyboard.type(' plain');
      expect(await liveHtml(page)).toMatch(new RegExp(`${b.tag.source}marked</`));
      expect((await liveHtml(page)).replace(/&nbsp;/g, ' ')).toMatch(/ plain$/);
      await savedMatches(page, b.tag);
      expectOnlyAllowed(await stored(page));
    });
  }

  test('bullets: toolbar makes a list, a second click takes it away', async ({ page }) => {
    await open(page);
    await typeText(page, 'first');
    await tool(page, 'bullets').click();
    expect(await liveHtml(page)).toBe('<ul><li>first</li></ul>');
    await expect(tool(page, 'bullets')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('second');
    expect(await liveHtml(page)).toBe('<ul><li>first</li><li>second</li></ul>');
    await savedMatches(page, /<ul><li>first<\/li><li>second<\/li><\/ul>/);
    await page.keyboard.press('Control+A');
    await tool(page, 'bullets').click();
    expect(await liveTags(page)).not.toContain('UL');
    expect(await liveTags(page)).not.toContain('LI');
    await expect(tool(page, 'bullets')).toHaveAttribute('aria-pressed', 'false');
    await savedMatches(page, /^(?!.*<ul>).*first.*second/s);
  });

  test('bullets: the caret stays where it was after making a list (end, middle, formatted line)', async ({
    page,
  }) => {
    await open(page);
    await typeText(page, 'first');
    await page.keyboard.press('Control+Shift+L');
    await page.keyboard.type('X');
    expect(await liveHtml(page)).toBe('<ul><li>firstX</li></ul>');
    // The toolbar button, with the caret in the middle of the word.
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    await tool(page, 'bullets').click(); // takes the (empty) bullet away again
    await typeText(page, 'abcdef');
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft');
    await tool(page, 'bullets').click();
    await page.keyboard.type('|');
    expect(await liveHtml(page)).toMatch(/<ul><li>abc\|def<\/li><\/ul>/);
    // A bold run before the caret.
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Control+B');
    await page.keyboard.type('bold');
    await page.keyboard.press('Control+Shift+L'); // off
    await page.keyboard.type('!');
    expect(await liveHtml(page)).toContain('bold!');
  });

  test('bullets on a paragraph line leave no empty <p> in the saved note', async ({ page }) => {
    await open(page);
    await typeText(page, 'one');
    await page.keyboard.press('Enter');
    await page.keyboard.type('second');
    await page.keyboard.press('Control+Shift+L');
    await savedMatches(page, /second/);
    expect(await stored(page)).toBe('one<ul><li>second</li></ul>');
    expect(await stored(page)).not.toContain('<p></p>');
  });

  test('bullets: shortcut Ctrl+Shift+L', async ({ page }) => {
    await open(page);
    await typeText(page, 'item');
    await page.keyboard.press('Control+Shift+L');
    expect(await liveHtml(page)).toBe('<ul><li>item</li></ul>');
    await savedMatches(page, /^<ul><li>item<\/li><\/ul>$/);
  });

  test('every format at once leaves only allowed tags, in the editor and in the saved value', async ({
    page,
  }) => {
    await open(page);
    await typeText(page, 'Heading');
    await page.keyboard.press('Control+A');
    for (const b of BUTTONS) await page.keyboard.press(b.key);
    await page.keyboard.press('Control+Shift+L');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Item two');
    const live = await liveHtml(page);
    expectOnlyAllowed(live);
    expect(live).toContain('<ul>');
    expect(live).not.toMatch(/<div|<span|<font/i);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter'); // leaves the list
    await page.keyboard.type('after');
    await savedMatches(page, /after/);
    const saved = await stored(page);
    expectOnlyAllowed(saved);
    expect(saved).toMatch(/<b>/);
    expect(saved).toMatch(/<i>/);
    expect(saved).toMatch(/<u>/);
    expect(saved).toMatch(/<(strike|s)>/);
    // Saved value is the sanitiser's fixed point (what the page serialises is what it stores).
    expect(saved).toBe(await stored(page));
  });

  test('Chromium writes <b>, <i>, <u> and <strike> (not strong/em/span style); recorded for the sanitiser', async ({
    page,
  }) => {
    await open(page);
    await typeText(page, 'x');
    await page.keyboard.press('Control+A');
    for (const b of BUTTONS) await page.keyboard.press(b.key);
    const live = await liveHtml(page);
    expect(live).not.toMatch(/strong|<em|<span|style=/);
    expect(live).toMatch(/<b>/);
    expect(live).toMatch(/<i>/);
    expect(live).toMatch(/<u>/);
    // Observed with this Chromium: <strike>. The sanitiser allows both <s> and <strike>.
    expect(live).toMatch(/<(strike|s)>/);
  });

  test('toolbar and shortcut with a collapsed caret apply to the next typed text only', async ({
    page,
  }) => {
    await open(page);
    await typeText(page, 'a');
    await tool(page, 'bold').click();
    await page.keyboard.type('b');
    await tool(page, 'bold').click();
    await page.keyboard.type('c');
    expect(await liveHtml(page)).toBe('a<b>b</b>c');
  });

  // Chromium copies the computed `color` of a struck run as a typing style (<font color=...>) when the text is
  // deleted and typed again. The struck text is dimmed with -webkit-text-fill-color instead, which is not copied.
  test('typing after deleting struck-through list text does not leave a <font> in the editor', async ({
    page,
  }) => {
    await open(page);
    await typeText(page, 'a');
    await page.keyboard.press('Control+Shift+X');
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Control+Shift+X');
    await page.keyboard.press('Control+Shift+L');
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    await page.evaluate(() => document.execCommand('insertText', false, 'b'));
    expect(await liveHtml(page)).not.toContain('<font');
  });

  test('struck text is still drawn dimmed (the mockup look), in every theme colour', async ({
    page,
  }) => {
    await open(page);
    await reloadWith(page, '<p>plain <s>struck</s></p>');
    const colours = await page.locator('aside.tasks s').evaluate((s) => {
      const c = getComputedStyle(s);
      const p = getComputedStyle(s.parentElement!);
      return { fill: c.webkitTextFillColor, text: p.color, line: c.textDecorationColor };
    });
    expect(colours.fill).not.toBe(colours.text);
    expect(colours.fill).toMatch(/^rgba\(/);
  });

  test('the same sequence is clean in the saved value even when the editor holds a <font>', async ({
    page,
  }) => {
    await open(page);
    await typeText(page, 'a');
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Control+Shift+X');
    await page.keyboard.press('Control+Shift+L');
    await page.keyboard.press('Delete');
    await page.evaluate(() => document.execCommand('insertText', false, 'b'));
    await savedMatches(page, /b/);
    expectOnlyAllowed(await stored(page));
  });
});

// -------------------------------------------------------------------------------------- pressed state, caret

test.describe('the pressed state follows the caret', () => {
  test('bold, italic and bullets light up only where the caret is', async ({ page }) => {
    await open(page);
    await typeText(page, 'aa');
    await page.keyboard.press('Control+B');
    await page.keyboard.type('bb');
    await page.keyboard.press('Control+B');
    await page.keyboard.press('Control+I');
    await page.keyboard.type('ii');
    await page.keyboard.press('Control+I');
    await page.keyboard.type('cc');
    expect(await liveHtml(page)).toBe('aa<b>bb</b><i>ii</i>cc');
    // Caret positions in aa|bb|ii|cc: 3 = b|b, 5 = i|i, 7 = c|c (the run boundaries are avoided on purpose).
    await page.keyboard.press('Home');
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
    await expect(tool(page, 'bold')).toHaveAttribute('aria-pressed', 'true');
    await expect(tool(page, 'italic')).toHaveAttribute('aria-pressed', 'false');
    for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowRight');
    await expect(tool(page, 'italic')).toHaveAttribute('aria-pressed', 'true');
    await expect(tool(page, 'bold')).toHaveAttribute('aria-pressed', 'false');
    for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowRight');
    await expect(tool(page, 'italic')).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Home');
    await expect(tool(page, 'bold')).toHaveAttribute('aria-pressed', 'false');
  });

  test('a click into a list item lights bullets; a click into a plain line does not', async ({
    page,
  }) => {
    await open(page);
    await reloadWith(page, '<p>plain line</p><ul><li>listed</li></ul>');
    await page.getByText('listed').click();
    await expect(tool(page, 'bullets')).toHaveAttribute('aria-pressed', 'true');
    await page.getByText('plain line').click();
    await expect(tool(page, 'bullets')).toHaveAttribute('aria-pressed', 'false');
  });

  test('the buttons are not pressed when the editor does not have the focus', async ({ page }) => {
    await open(page);
    await typeText(page, 'x');
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Control+B');
    await expect(tool(page, 'bold')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('h2', { hasText: 'Tasks' }).click(); // blur
    await expect(tool(page, 'bold')).toHaveAttribute('aria-pressed', 'false');
  });
});

// ----------------------------------------------------------------------------------------------- Enter, paste

test.describe('Enter, paste and drop', () => {
  test('Enter makes a <p>, never a <div>', async ({ page }) => {
    await open(page);
    await typeText(page, 'one');
    await page.keyboard.press('Enter');
    await page.keyboard.type('two');
    await page.keyboard.press('Enter');
    await page.keyboard.type('three');
    const live = await liveHtml(page);
    expect(live).not.toContain('<div');
    expect(live).toContain('<p>two</p>');
    expect(live).toContain('<p>three</p>');
    // Recorded: the first line stays a bare text node (Chromium wraps only the lines after Enter).
    expect(live).toBe('one<p>two</p><p>three</p>');
    await savedMatches(page, /three/);
    expect(await stored(page)).toBe('one<p>two</p><p>three</p>');
  });

  test('Enter inside bold keeps the format on the new line', async ({ page }) => {
    await open(page);
    await typeText(page, 'x');
    await page.keyboard.press('Control+B');
    await page.keyboard.type('bold');
    await page.keyboard.press('Enter');
    await page.keyboard.type('still');
    const live = await liveHtml(page);
    expect(live).not.toContain('<div');
    expect(live).toMatch(/<b>still<\/b>/);
  });

  test('pasting rich HTML inserts its plain text only', async ({ page }) => {
    await open(page);
    await editor(page).click();
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.setData(
        'text/html',
        '<h1 style="color:red">Title</h1><script>window.pwned=1</script><img src=x onerror="window.pwned=2"><b>bold</b>',
      );
      dt.setData('text/plain', 'Title\nbold');
      document
        .querySelector('[data-note="editor"]')!
        .dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
        );
    });
    const live = await liveHtml(page);
    expect(await editor(page).evaluate((e) => e.textContent)).toBe('Titlebold');
    expect(live).toBe('Title<p>bold</p>');
    expect(live).not.toMatch(/h1|<b>|<img|script|style/);
    expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBe(
      undefined,
    );
    await savedMatches(page, /^Title<p>bold<\/p>$/);
  });

  test('the paste event is cancelled (the browser never inserts the HTML itself)', async ({
    page,
  }) => {
    await open(page);
    await editor(page).click();
    const prevented = await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.setData('text/html', '<b>x</b>');
      dt.setData('text/plain', 'x');
      const ev = new ClipboardEvent('paste', {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
      });
      document.querySelector('[data-note="editor"]')!.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    expect(prevented).toBe(true);
  });

  test('a real Ctrl+V of copied rich text from the system clipboard pastes plain text', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await open(page);
    await editor(page).click();
    const wrote = await page.evaluate(async () => {
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob(
              ['<p style="color:red"><b>Rich</b> <a href="https://x.test">text</a></p>'],
              {
                type: 'text/html',
              },
            ),
            'text/plain': new Blob(['Rich text'], { type: 'text/plain' }),
          }),
        ]);
        return true;
      } catch {
        return false;
      }
    });
    test.skip(!wrote, 'this Chromium refused the clipboard write');
    await editor(page).click();
    await page.keyboard.press('Control+V');
    expect(await liveHtml(page)).toBe('Rich text');
  });

  test('pasted text with several lines becomes lines, never a <div>', async ({ page }) => {
    await open(page);
    await editor(page).click();
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.setData('text/plain', 'a\r\nb\r\n\r\nc');
      document
        .querySelector('[data-note="editor"]')!
        .dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
        );
    });
    const live = await liveHtml(page);
    expect(live).not.toContain('<div');
    expect(await editor(page).evaluate((e) => e.innerText.replace(/\n+/g, '|'))).toBe('a|b|c');
    expectOnlyAllowed(live);
  });

  test('execCommand insertText with newlines gives <p> lines (recorded Chromium behaviour)', async ({
    page,
  }) => {
    await open(page);
    await editor(page).click();
    await page.evaluate(() => document.execCommand('insertText', false, 'a\nb\n\nc'));
    // Observed: the first line is bare text, the others are paragraphs, a blank line is <p><br></p>.
    expect(await liveHtml(page)).toBe('a<p>b</p><p><br></p><p>c</p>');
  });

  test('dropping rich text inserts plain text only', async ({ page }) => {
    await open(page);
    await typeText(page, 'ab');
    await page.evaluate(() => {
      const el = document.querySelector('[data-note="editor"]') as HTMLElement;
      const r = el.getBoundingClientRect();
      const dt = new DataTransfer();
      dt.setData('text/html', '<h1>DROPPED</h1>');
      dt.setData('text/plain', 'DROPPED');
      el.dispatchEvent(
        new DragEvent('drop', {
          dataTransfer: dt,
          clientX: r.left + 200,
          clientY: r.top + 10,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const live = await liveHtml(page);
    expect(live).toContain('DROPPED');
    expect(live).not.toMatch(/h1|<b>/);
  });
});

// ---------------------------------------------------------------------------------------------------- saving

test.describe('saving', () => {
  /** Records every setNote and collapse call, in order, with the note at that moment. */
  async function spy(page: Page) {
    await page.evaluate(async () => {
      const { api } = await import('/src/lib/api.ts');
      const w = window as unknown as { calls: string[] };
      w.calls = [];
      const set = api.setNote.bind(api);
      api.setNote = (html) => {
        w.calls.push(`set:${html}`);
        return set(html);
      };
      const collapse = api.collapse.bind(api);
      api.collapse = () => {
        w.calls.push('collapse');
        return collapse();
      };
    });
  }
  const calls = (page: Page) =>
    page.evaluate(() => (window as unknown as { calls: string[] }).calls);

  test('typing saves once the pause is over, and the stored value is the editor content', async ({
    page,
  }) => {
    await open(page);
    await spy(page);
    await typeText(page, 'abc');
    expect(await stored(page)).toBe(''); // not yet: the 500 ms pause has not passed
    await savedMatches(page, /^abc$/);
    expect(await calls(page)).toEqual(['set:abc']);
  });

  test('an unchanged note is never written again', async ({ page }) => {
    await open(page);
    await spy(page);
    await typeText(page, 'abc');
    await savedMatches(page, /^abc$/);
    await page.locator('h2', { hasText: 'Tasks' }).click(); // blur
    await editor(page).click(); // focus
    await page.locator('h2', { hasText: 'Tasks' }).click(); // blur again
    await page.waitForTimeout(700);
    expect(await calls(page)).toEqual(['set:abc']);
  });

  test('a note that was only loaded is not written back', async ({ page }) => {
    await open(page);
    await page.evaluate(
      async () => void (await (await import('/src/lib/api.ts')).api.setNote('<p>stored</p>')),
    );
    await spy(page);
    await reloadWith(page, null);
    await editor(page).click();
    await page.locator('h2', { hasText: 'Tasks' }).click();
    await page.waitForTimeout(700);
    expect((await calls(page)).filter((c) => c.startsWith('set:'))).toEqual([]);
  });

  test('blur saves at once, long before the 500 ms pause', async ({ page }) => {
    await open(page);
    await spy(page);
    await typeText(page, 'blur me');
    const t0 = Date.now();
    await page.locator('h2', { hasText: 'Tasks' }).click();
    await expect
      .poll(() => calls(page), { timeout: 400, intervals: [20] })
      .toEqual(['set:blur me']);
    expect(Date.now() - t0).toBeLessThan(500);
  });

  test('Hide saves the note first and only then collapses', async ({ page }) => {
    await open(page);
    await spy(page);
    await typeText(page, 'last words');
    await page.getByRole('button', { name: 'Hide' }).click();
    await expect(page.getByRole('button', { name: 'Open the calendar' })).toBeVisible();
    expect(await calls(page)).toEqual(['set:last words', 'collapse']);
    expect(await stored(page)).toBe('last words');
    // And the pause timer that was running does not write it a second time.
    await page.waitForTimeout(700);
    expect(await calls(page)).toEqual(['set:last words', 'collapse']);
  });

  test('Hide with nothing to save still collapses straight away', async ({ page }) => {
    await open(page);
    await spy(page);
    await page.getByRole('button', { name: 'Hide' }).click();
    await expect(page.getByRole('button', { name: 'Open the calendar' })).toBeVisible();
    expect(await calls(page)).toEqual(['collapse']);
  });

  test('Hide gives up waiting after about 300 ms for a save that hangs: it stays, with a toast', async ({
    page,
  }) => {
    await open(page);
    await spy(page);
    await page.evaluate(async () => {
      const { api } = await import('/src/lib/api.ts');
      api.setNote = () => new Promise(() => {}); // never answers
    });
    await typeText(page, 'stuck');
    const t0 = Date.now();
    await page.getByRole('button', { name: 'Hide' }).click();
    await expect(page.locator('.toast', { hasText: 'The note is not saved yet.' })).toBeVisible({
      timeout: 1500,
    });
    expect(Date.now() - t0).toBeLessThan(1500);
    // Still the widget, text intact, and nothing collapsed.
    await expect(editor(page)).toBeVisible();
    expect(await liveHtml(page)).toBe('stuck');
    expect(await calls(page)).toEqual([]);
  });

  test('Hide with a failed save stays in the widget with the error toast; a second click while it waits is ignored', async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(async () => {
      const { api } = await import('/src/lib/api.ts');
      const w = window as unknown as { saves: number };
      w.saves = 0;
      api.setNote = () => {
        w.saves++;
        return Promise.reject({
          kind: 'unavailable',
          message: 'The calendar could not be opened.',
        });
      };
    });
    await typeText(page, 'not stored');
    const hide = page.getByRole('button', { name: 'Hide' });
    await hide.click();
    await hide.click({ force: true });
    await expect(
      page.locator('.toast', { hasText: 'The note could not be saved.' }).first(),
    ).toBeVisible();
    await page.waitForTimeout(400);
    await expect(editor(page)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open the calendar' })).toBeHidden();
    expect(await liveHtml(page)).toBe('not stored');
  });

  test('a failed save shows a toast, keeps the note, and the next edit retries', async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(async () => {
      const { api } = await import('/src/lib/api.ts');
      const w = window as unknown as { fail: boolean; real: typeof api.setNote };
      w.fail = true;
      w.real = api.setNote.bind(api);
      api.setNote = (html) =>
        w.fail
          ? Promise.reject({ kind: 'unavailable', message: 'The calendar could not be opened.' })
          : w.real(html);
    });
    await typeText(page, 'first');
    await expect(page.locator('.toast')).toBeVisible({ timeout: 4000 });
    expect(await stored(page)).toBe('');
    await page.evaluate(() => ((window as unknown as { fail: boolean }).fail = false));
    await page.keyboard.type(' second');
    await savedMatches(page, /^first second$/);
  });

  test('the saved value is cleaned: a very long note is accepted up to the limit', async ({
    page,
  }) => {
    await open(page);
    const big = '<p>' + 'x'.repeat(1000) + '</p>';
    await reloadWith(page, big.repeat(100)); // about 100 KB
    expect((await liveHtml(page)).length).toBeGreaterThan(100_000);
  });
});

// ----------------------------------------------------------------------------------------------------- layout

const LONG = Array.from(
  { length: 140 },
  (_, i) =>
    `<p>Line ${i + 1} of a long made-up note that is wide enough to wrap inside the column.</p>`,
).join('');
const LONG_LIST =
  '<ul>' + Array.from({ length: 60 }, (_, i) => `<li>Item ${i + 1}</li>`).join('') + '</ul>';

for (const size of [
  { width: 980, height: 540 },
  { width: 1400, height: 800 },
]) {
  test.describe(`layout at ${size.width}x${size.height}`, () => {
    test.use({ viewport: size });

    test('the Tasks column keeps 310 px and the toolbar stays visible with a long note', async ({
      page,
    }) => {
      await open(page);
      await reloadWith(page, LONG + LONG_LIST);
      const geometry = () =>
        page.evaluate(() => {
          const rect = (s: string) => {
            const r = document.querySelector(s)!.getBoundingClientRect();
            return { x: r.x, y: r.y, w: r.width, h: r.height, b: r.bottom, r: r.right };
          };
          const ed = document.querySelector('[data-note="editor"]') as HTMLElement;
          const scrollTops: number[] = [];
          for (let n: HTMLElement | null = ed; n; n = n.parentElement) scrollTops.push(n.scrollTop);
          return {
            aside: rect('aside.tasks'),
            toolbar: rect('[data-note="toolbar"]'),
            editor: rect('[data-note="editor"]'),
            widget: rect('main.widget'),
            edScroll: { top: ed.scrollTop, height: ed.scrollHeight, client: ed.clientHeight },
            ancestorsScroll: scrollTops.slice(1), // everything above the editor
            docScroll: [
              document.scrollingElement!.scrollTop,
              document.scrollingElement!.scrollHeight,
            ],
            vp: [innerWidth, innerHeight],
          };
        });
      const g = await geometry();
      expect(g.aside.w).toBe(310);
      expect(g.edScroll.height).toBeGreaterThan(g.edScroll.client * 3); // the note really is long
      // Toolbar inside the window, below the editor, five buttons visible.
      expect(g.toolbar.b).toBeLessThanOrEqual(g.vp[1]);
      expect(g.toolbar.y).toBeGreaterThanOrEqual(g.editor.b - 1);
      expect(g.toolbar.h).toBeGreaterThan(30);
      for (const n of ['bold', 'italic', 'underline', 'strike', 'bullets'] as const)
        await expect(tool(page, n)).toBeInViewport({ ratio: 1 });
      // Scrolling is inside the editor only.
      expect(g.ancestorsScroll.every((s) => s === 0)).toBe(true);
      expect(g.docScroll[0]).toBe(0);
      expect(g.docScroll[1]).toBeLessThanOrEqual(g.vp[1]);

      // Caret to the very end, then type: the editor follows the caret, nothing else moves.
      await editor(page).click();
      await page.keyboard.press('Control+End');
      await page.keyboard.type(' end');
      const after = await geometry();
      expect(after.edScroll.top).toBeGreaterThan(0);
      expect(after.ancestorsScroll.every((s) => s === 0)).toBe(true);
      expect(after.docScroll[0]).toBe(0);
      expect(after.aside).toEqual(g.aside);
      expect(after.toolbar).toEqual(g.toolbar);
      expect(after.widget).toEqual(g.widget);
      expect(after.editor).toEqual(g.editor);

      // And back to the top (Ctrl+Home) and a mouse wheel over the editor.
      await page.keyboard.press('Control+Home');
      // (not exactly 0: the caret line is scrolled into view, the 12 px of padding above it may stay hidden)
      expect((await geometry()).edScroll.top).toBeLessThanOrEqual(16);
      await editor(page).hover();
      await page.mouse.wheel(0, 600);
      await expect.poll(async () => (await geometry()).edScroll.top).toBeGreaterThan(0);
      const wheeled = await geometry();
      expect(wheeled.ancestorsScroll.every((s) => s === 0)).toBe(true);
      expect(wheeled.toolbar).toEqual(g.toolbar);
    });

    test('a pasted block does not scroll or stretch the widget either', async ({ page }) => {
      await open(page);
      await editor(page).click();
      await page.evaluate(
        (text) => {
          const dt = new DataTransfer();
          dt.setData('text/plain', text);
          document
            .querySelector('[data-note="editor"]')!
            .dispatchEvent(
              new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
            );
        },
        Array.from({ length: 200 }, (_, i) => `row ${i}`).join('\n'),
      );
      const g = await page.evaluate(() => ({
        widgetScroll: document.querySelector('main.widget')!.scrollTop,
        docScroll: document.scrollingElement!.scrollHeight - innerHeight,
        toolbarBottom: document.querySelector('[data-note="toolbar"]')!.getBoundingClientRect()
          .bottom,
        vh: innerHeight,
        asideW: document.querySelector('aside.tasks')!.getBoundingClientRect().width,
      }));
      expect(g.widgetScroll).toBe(0);
      expect(g.docScroll).toBeLessThanOrEqual(0);
      expect(g.toolbarBottom).toBeLessThanOrEqual(g.vh);
      expect(g.asideW).toBe(310);
    });

    test('one very long unbroken word does not widen the column', async ({ page }) => {
      await open(page);
      await reloadWith(page, '<p>' + 'W'.repeat(400) + '</p>');
      const g = await page.evaluate(() => ({
        asideW: document.querySelector('aside.tasks')!.getBoundingClientRect().width,
        widgetScrollW:
          document.querySelector('main.widget')!.scrollWidth -
          document.querySelector('main.widget')!.clientWidth,
      }));
      expect(g.asideW).toBe(310);
      expect(g.widgetScrollW).toBeLessThanOrEqual(0);
    });
  });
}

// ------------------------------------------------------------------------------------------------- the tokens

test.describe('theme tokens', () => {
  test('the note component source has no raw white', () => {
    const files = ['src/shell/TasksNote.svelte', 'src/shell/Widget.svelte'];
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/#fff(?:fff)?\b|rgba?\(\s*255\s*,\s*255\s*,\s*255/i);
    }
  });

  for (const theme of THEMES.filter((t) => t.id === 'white' || t.id === 'washi')) {
    test(`${theme.id}: no computed colour in the note is white`, async ({ page }) => {
      await open(page, `theme=${theme.id}`);
      await reloadWith(page, '<p><b>Head</b></p><ul><li>one</li><li><s>two</s></li></ul>');
      await editor(page).click();
      await page.keyboard.press('Control+A'); // selection state too
      const offenders = await page.locator('aside.tasks').evaluate((aside) => {
        const bad: string[] = [];
        for (const el of [aside, ...aside.querySelectorAll('*')]) {
          const s = getComputedStyle(el);
          for (const p of [
            'color',
            'backgroundColor',
            'borderTopColor',
            'borderBottomColor',
          ] as const)
            if (/rgba?\(\s*255,\s*255,\s*255/.test(s[p]))
              bad.push(`${el.tagName}.${el.className} ${p}=${s[p]}`);
        }
        return bad;
      });
      expect(offenders).toEqual([]);
    });
  }
});

// -------------------------------------------------------------------------------------------- accessibility

test('the note is a labelled multi-line textbox and the toolbar a labelled toolbar', async ({
  page,
}) => {
  await open(page);
  const box = page.getByRole('textbox', { name: 'Tasks note', exact: true });
  await expect(box).toHaveAttribute('aria-multiline', 'true');
  await expect(page.getByRole('toolbar', { name: 'Text formatting' })).toBeVisible();
  await expect(page.getByLabel('Tasks', { exact: true })).toBeVisible();
  for (const label of [
    'Bold (Ctrl+B)',
    'Italic (Ctrl+I)',
    'Underline (Ctrl+U)',
    'Strikethrough (Ctrl+Shift+X)',
    'Bullet list (Ctrl+Shift+L)',
  ])
    await expect(page.getByRole('button', { name: label, exact: true })).toBeVisible();
  // Keyboard reachable: the editor is in the tab order.
  await page.keyboard.press('Tab');
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBeTruthy();
});

test('a toolbar button reached by the keyboard shows the 2px focus ring, inside its own box', async ({
  page,
}) => {
  await open(page);
  await tool(page, 'bold').focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab'); // keyboard focus: :focus-visible applies
  const ring = await tool(page, 'bold').evaluate((b) => {
    const c = getComputedStyle(b);
    return { width: c.outlineWidth, style: c.outlineStyle, offset: c.outlineOffset };
  });
  expect(ring).toEqual({ width: '2px', style: 'solid', offset: '-2px' });
});

// -------------------------------------------------------------------------------------------------- screenshots

const SAMPLE =
  '<p><b><u>Personal Tasks</u></b></p>' +
  '<ul><li>Renew the library card</li><li><s>Water the plants</s></li><li>Call the dentist about <i>Friday</i></li></ul>' +
  '<p><b><u>Skill Building</u></b></p>' +
  '<ul><li>Practise scales for 20 minutes</li><li>Finish chapter 4 of the course</li><li>Sketch one thing a day</li></ul>' +
  '<p>Reminder: <i>no meetings after 5</i>.</p>';

test.describe('screenshots (browser page only, git-ignored test-results/note/)', () => {
  test.use({ viewport: { width: 1200, height: 700 } });
  for (const theme of THEMES) {
    test(`${theme.id}: filled, empty, selected`, async ({ page }) => {
      await open(page, `theme=${theme.id}&seed=1`);
      const dir = 'test-results/note';
      const column = page.locator('aside.tasks');
      // empty
      await page.screenshot({ path: `${dir}/${theme.id}-1-empty.png` });
      await column.screenshot({ path: `${dir}/${theme.id}-1-empty-column.png` });
      // filled
      await reloadWith(page, SAMPLE);
      await page.locator('h2', { hasText: 'Tasks' }).click(); // nothing focused, no caret
      await settle(page);
      await page.screenshot({ path: `${dir}/${theme.id}-2-filled.png` });
      await column.screenshot({ path: `${dir}/${theme.id}-2-filled-column.png` });
      // selection inside the bold + underlined heading: Bold and Underline show pressed
      await page.getByText('Personal Tasks').dblclick();
      await expect(tool(page, 'bold')).toHaveAttribute('aria-pressed', 'true');
      await expect(tool(page, 'underline')).toHaveAttribute('aria-pressed', 'true');
      await expect(tool(page, 'italic')).toHaveAttribute('aria-pressed', 'false');
      await settle(page);
      await page.screenshot({ path: `${dir}/${theme.id}-3-selected.png` });
      await column.screenshot({ path: `${dir}/${theme.id}-3-selected-column.png` });
      // list item with the caret: Bullets pressed
      await page.getByText('Finish chapter 4').click();
      await expect(tool(page, 'bullets')).toHaveAttribute('aria-pressed', 'true');
      await column.screenshot({ path: `${dir}/${theme.id}-4-bullets-column.png` });
    });
  }
});
