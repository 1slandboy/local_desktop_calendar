// Prepares helper-ram.ps1: fictional files under devtools-out/, and one event "RAM probe" (today) with a text file and a
// macro file attached, in the data folder of the `.test.dev` identifier (the one the measure build uses). Uses the
// scripts' test build for that. No screenshots.
//   node scripts/devtools/helper-ram-seed.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { launch, sleep, until } from './harness.mjs';

const files = resolve('devtools-out/ram-files');
mkdirSync(files, { recursive: true });
const text = resolve(files, 'probe.txt');
const macro = resolve(files, 'probe.xlsm');
writeFileSync(text, 'fictional');
writeFileSync(macro, 'fictional');

const app = await launch({
  dataDir: resolve(process.env.LOCALAPPDATA, 'app.desktopglasscalendar.test.dev'),
});
try {
  await app.connect();
  await until(() => app.status().visible);
  await sleep(2500);
  const day = new Date().toLocaleDateString('en-CA');
  const { occurrences } = await app.invoke('list_occurrences', { from: day, to: day });
  for (const o of occurrences)
    if (o.title === 'RAM probe') await app.invoke('delete_event', { id: o.eventId });
  const picked = await app.invoke('test_pick_attachments', { paths: [text, macro] });
  await app.invoke('create_event', {
    input: {
      calendarId: 1,
      title: 'RAM probe',
      allDay: true,
      start: day,
      end: day,
      attachments: { add: picked.files.map((f) => f.token) },
    },
  });
  console.log('seeded');
} finally {
  await app.stop();
}
