// View switching in the real app, drawing included, against the 100 ms target (BUILD_V1.md section 9). Uses the
// scripts' test build (release profile; `pnpm build:testdev`) with a fresh temporary data folder, so no real data is
// opened. No screenshots.
//   node scripts/devtools/switch-timing.mjs [--rounds 10]
// "frame"  = click to the first painted frame of the new view;
// "events" = click to the frame painted after the last change to the page (the new range's events are in).
import { freshDir, launch, sleep, until } from './harness.mjs';

const args = process.argv.slice(2);
const ROUNDS = Number(args.includes('--rounds') ? args[args.indexOf('--rounds') + 1] : 10);

const pad = (n) => String(n).padStart(2, '0');
const key = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayFromNow = (n) => {
  const d = new Date();
  return key(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
};

/** `count` single events spread over two years around today, and `series` daily series that started a year ago. */
async function seed(app, count, series) {
  await app.page.evaluate(
    async ([events, daily, start]) => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      for (const input of [...events, ...daily.map((s) => ({ ...s, ...start }))])
        await invoke('create_event', { input });
    },
    [
      Array.from({ length: count }, (_, i) => {
        const day = dayFromNow((i % 730) - 365);
        const hour = 8 + (i % 10);
        return {
          calendarId: 1 + (i % 4),
          title: `Sample event ${i}`,
          allDay: false,
          start: `${day}T${pad(hour)}:00`,
          end: `${day}T${pad(hour + 1)}:00`,
          tzStart: 'UTC',
        };
      }),
      Array.from({ length: series }, (_, i) => ({
        calendarId: 1 + (i % 4),
        title: `Sample series ${i}`,
        allDay: true,
        repeat: { freq: 'daily' },
      })),
      { start: dayFromNow(-365), end: dayFromNow(-365) },
    ],
  );
}

const measure = (app, label) =>
  app.page.evaluate(async (name) => {
    // A CSS selector (starting with '.') or a button's accessible name.
    const button = name.startsWith('.')
      ? document.querySelector(name)
      : [...document.querySelectorAll('button')].find(
          (b) => (b.getAttribute('aria-label') ?? b.textContent.trim()) === name,
        );
    if (!button) throw new Error(`no button ${name}`);
    const painted = () =>
      new Promise((r) => requestAnimationFrame(() => setTimeout(() => r(performance.now()), 0)));
    let changed = performance.now();
    let settled = 0;
    const observer = new MutationObserver(() => {
      changed = performance.now();
      void painted().then((t) => (settled = t));
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    const start = performance.now();
    button.click();
    const frame = (await painted()) - start;
    while (performance.now() - changed < 700) await new Promise((r) => setTimeout(r, 50));
    observer.disconnect();
    return { frame, events: Math.max(settled - start, frame) };
  }, label);

const quantile = (list, q) => {
  const s = [...list].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]);
};

async function run(title, count, series) {
  const app = await launch({ dataDir: freshDir('data') });
  try {
    await app.connect();
    await until(() => app.status().visible);
    await seed(app, count, series);
    await sleep(3000);
    const results = {};
    // The app starts on Month in a fresh folder.
    const steps = [
      ['Month → Week', 'Week'],
      ['Week → Day', 'Day'],
      ['Day: pick another day', '.mini .mc:nth-child(10)'],
      ['Day: pick a day back', '.mini .mc:nth-child(17)'],
      ['Day → Month', 'Month'],
      ['Month → next month', 'Next'],
      ['Month → previous month', 'Previous'],
    ];
    for (let i = 0; i < ROUNDS; i++) {
      for (const [label, button] of steps) {
        const r = await measure(app, button);
        (results[label] ??= []).push(r);
      }
    }
    console.log(`\n${title} (${ROUNDS} rounds; ms: median / worst)`);
    for (const [label, list] of Object.entries(results)) {
      const col = (k) =>
        `${quantile(
          list.map((r) => r[k]),
          0.5,
        )} / ${quantile(
          list.map((r) => r[k]),
          1,
        )}`;
      console.log(`  ${label.padEnd(24)} frame ${col('frame').padEnd(12)} events ${col('events')}`);
    }
  } finally {
    await app.stop();
  }
}

await run('2,000 events', 2000, 0);
await run('very heavy: 2,000 events + 400 daily series', 2000, 400);
