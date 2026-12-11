// Entry point for the one scheduled job: `node dist/jobs/run.js tick` every 15 minutes.
// A tick gathers new reports, writes and checks cards for stories that need it, scores heat, and publishes.
import { gather, backfillImages } from './gather.js';
import { heat } from './heat.js';
import { edition } from './edition.js';
import { publish } from './publish.js';
import { pool } from '../lib/db.js';

async function tick() {
  const g = await gather();
  const e = await edition();
  const i = await backfillImages();
  const h = await heat();
  const p = await publish();
  return { ...g, ...e, ...i, ...h, ...p };
}

const jobs = { tick, gather, images: backfillImages, heat, edition, publish } as const;
const name = (process.argv[2] ?? 'tick') as keyof typeof jobs;

if (!jobs[name]) { console.error(`unknown job: ${name}`); process.exit(2); }
const started = Date.now();
jobs[name]()
  .then(r => console.log(JSON.stringify({ job: name, ms: Date.now() - started, ...r })))
  .catch(e => { console.error(e); process.exitCode = 1; })
  .finally(() => pool.end());
