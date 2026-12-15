// For memory-step8.ps1: sets or reads the Tasks note in the data folder of the `.test.dev` identifier (the one the
// measure build uses), through the scripts' test build (`pnpm build:testdev`, same identifier, never running at the same
// time as the measured exe). It refuses any other folder. Made-up text only. No screenshots.
//   node scripts/devtools/memory-note-step8.mjs empty   -> the note is '' (placeholder)
//   node scripts/devtools/memory-note-step8.mjs big     -> about 50 KB of paragraphs and bullets (p, ul, li only)
//   node scripts/devtools/memory-note-step8.mjs read    -> prints what is stored (length, whether it has b / ul)
// The last line printed is one JSON object.
import { basename, dirname, resolve } from 'node:path';
import { launch, sleep, until } from './harness.mjs';

const mode = process.argv[2];
if (!['empty', 'big', 'read'].includes(mode)) throw new Error('mode: empty | big | read');
const dataDir = resolve(process.env.LOCALAPPDATA, 'app.desktopglasscalendar.test.dev');
if (
  basename(dataDir) !== 'app.desktopglasscalendar.test.dev' ||
  dirname(dataDir) !== resolve(process.env.LOCALAPPDATA)
)
  throw new Error(`refusing: not the .test.dev data folder: ${dataDir}`);

const words =
  'amber river lantern quiet meadow copper window harbour pencil velvet orchard signal marble thistle anchor ribbon pebble canvas glacier whisper'.split(
    ' ',
  );
/** Made-up text, deterministic: n words starting at a given offset. */
const sentence = (seed, n) =>
  Array.from(
    { length: n },
    (_, i) => words[(seed * 7 + i * 3 + ((seed * i) % 5)) % words.length],
  ).join(' ');
function bigNote(targetBytes) {
  const parts = [];
  let size = 0;
  for (let i = 0; size < targetBytes; i++) {
    const chunk =
      i % 3 === 2
        ? `<ul>${Array.from({ length: 4 }, (_, k) => `<li>${sentence(i * 10 + k, 7)}.</li>`).join('')}</ul>`
        : `<p>${sentence(i, 38)}.</p>`;
    parts.push(chunk);
    size += chunk.length;
  }
  return parts.join('');
}

const app = await launch({ dataDir });
try {
  await app.connect();
  await until(() => app.status().visible);
  await sleep(1500);
  let out;
  if (mode === 'read') {
    const { html } = await app.invoke('get_note');
    out = {
      mode,
      bytes: html.length,
      hasBold: /<(b|strong)>/.test(html),
      hasList: /<ul>\s*<li>/.test(html),
      textChars: html.replace(/<[^>]*>/g, '').length,
    };
  } else {
    const wanted = mode === 'big' ? bigNote(50_000) : '';
    const saved = await app.invoke('set_note', { html: wanted });
    const back = await app.invoke('get_note');
    if (back.html !== saved.html)
      throw new Error('the stored note differs from what set_note returned');
    if (mode === 'big' && saved.html !== wanted)
      throw new Error('the sanitiser changed the made-up note');
    out = {
      mode,
      bytes: back.html.length,
      onlyPUlLi: !/<(?!\/?(p|ul|li)\b)[a-z]/i.test(back.html),
    };
  }
  console.log(JSON.stringify({ folder: dataDir, ...out }));
} finally {
  await app.stop();
}
