// Entry point for the one scheduled job: `node dist/jobs/run.js tick` every 15 minutes.
// A tick gathers new reports, writes and checks cards for stories that need it, scores heat, and publishes.
import { gather, backfillImages } from './gather.js';
import { heat } from './heat.js';
import { edition } from './edition.js';
import { publish } from './publish.js';
import { videos } from './videos.js';
import { factcheck } from './factcheck.js';
import { translate } from './translate.js';
import { pool } from '../lib/db.js';

// Each step runs even if an earlier one fails (e.g. a quota), so the feed keeps publishing.
const errors: string[] = [];
async function step<T extends object>(name: string, fn: () => Promise<T>): Promise<Partial<T>> {
  try { return await fn(); } catch (e) { console.error(`${name} failed:`, e); errors.push(name); return {}; }
}

async function tick() {
  const g = await step('gather', gather);
  const e = await step('edition', edition);
  const i = await step('images', backfillImages);
  const v = await step('videos', videos);
  const f = await step('factcheck', factcheck);
  const t = await step('translate', translate);
  const h = await step('heat', heat);
  const p = await step('publish', publish);
  if (errors.length) process.exitCode = 1; // still shows red in Actions so failures get noticed
  return { ...g, ...e, ...i, ...v, ...f, ...t, ...h, ...p, failed: errors };
}

const jobs = { tick, gather, images: backfillImages, videos, factcheck, translate, heat, edition, publish } as const;
const name = (process.argv[2] ?? 'tick') as keyof typeof jobs;

if (!jobs[name]) { console.error(`unknown job: ${name}`); process.exit(2); }
const started = Date.now();
jobs[name]()
  .then(r => console.log(JSON.stringify({ job: name, ms: Date.now() - started, ...r })))
  .catch(e => { console.error(e); process.exitCode = 1; })
  .finally(() => pool.end());
