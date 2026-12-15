// For memory-phase1.ps1: one fictional event "RAM probe" on a day of this month that has no other event, in the data
// folder of the `.test.dev` identifier. Earlier "RAM probe" events of this month are removed first. Writes the day to
// devtools-out/memory-probe.json. Uses the scripts' test build. No screenshots.
//   node scripts/devtools/memory-seed.mjs
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { launch, sleep, until } from './harness.mjs';

const app = await launch({
  dataDir: resolve(process.env.LOCALAPPDATA, 'app.desktopglasscalendar.test.dev'),
});
try {
  await app.connect();
  await until(() => app.status().visible);
  await sleep(2500);
  const now = new Date();
  const key = (d) => new Date(now.getFullYear(), now.getMonth(), d).toLocaleDateString('en-CA');
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const range = () => app.invoke('list_occurrences', { from: key(1), to: key(last) });
  for (const o of (await range()).occurrences)
    if (o.title === 'RAM probe') await app.invoke('delete_event', { id: o.eventId });
  const used = new Set();
  for (const o of (await range()).occurrences) {
    for (let d = 1; d <= last; d++)
      if (o.start.slice(0, 10) <= key(d) && key(d) <= o.end.slice(0, 10)) used.add(d);
  }
  const day = Array.from({ length: last }, (_, i) => i + 1).find((d) => !used.has(d));
  if (!day) throw new Error('no free day in this month');
  await app.invoke('create_event', {
    input: { calendarId: 1, title: 'RAM probe', allDay: true, start: key(day), end: key(day) },
  });
  writeFileSync('devtools-out/memory-probe.json', JSON.stringify({ day: key(day) }));
  console.log(`seeded on ${key(day)}`);
} finally {
  await app.stop();
}
