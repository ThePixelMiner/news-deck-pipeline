// Checks each service whose key is set, one by one. Prints OK / FAIL / NOT SET. Never prints a key.
import { GoogleGenAI } from '@google/genai';
import { S3Client, ListObjectsV2Command } from '@aws-sdk/client-s3';
import pg from 'pg';

const env = process.env;
type Result = [string, 'OK' | 'FAIL' | 'NOT SET', string];
const results: Result[] = [];

async function check(name: string, needs: string[], fn: () => Promise<string>) {
  if (needs.some(k => !env[k])) return results.push([name, 'NOT SET', `needs ${needs.join(', ')}`]);
  try { results.push([name, 'OK', await fn()]); }
  catch (e) { results.push([name, 'FAIL', String((e as Error).message).slice(0, 200)]); }
}

await check('1. Gemini', ['GEMINI_API_KEY'], async () => {
  const ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  const names: string[] = [];
  for await (const m of await ai.models.list()) if (m.name && /flash|embedding/.test(m.name)) names.push(m.name.replace('models/', ''));
  console.log('Models this key can use:', names.join(', '));
  const r = await ai.models.generateContent({ model: env.WRITE_MODEL ?? 'gemini-3.5-flash-lite', contents: 'Reply with the single word: ready' });
  return `writes ("${r.text?.trim()}")`;
});

await check('1b. Local embeddings', [], async () => {
  const { embedLocal } = await import('./lib/embed-local.js');
  const [a, b, c] = await embedLocal(['Heavy rain lashes Chennai, schools shut', 'சென்னையில் கனமழை, பள்ளிகளுக்கு விடுமுறை', 'India beat Australia in the second Test']);
  const cos = (x: number[], y: number[]) => x.reduce((s, v, i) => s + v * y[i], 0);
  return `${a.length} numbers; same story EN/TA similarity ${cos(a, b).toFixed(2)}, different story ${cos(a, c).toFixed(2)}`;
});

await check('2. Supabase database', ['DATABASE_URL'], async () => {
  const c = new pg.Client({ connectionString: env.DATABASE_URL, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 15000, query_timeout: 15000 });
  await c.connect();
  const v = await c.query(`select default_version as extversion from pg_available_extensions where name = 'vector'`);
  await c.end();
  return v.rows.length ? `connected, pgvector ${v.rows[0].extversion} available` : 'connected, but pgvector is not available';
});

await check('3. Cloudflare R2', ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'], async () => {
  const s3 = new S3Client({ region: 'auto', endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: env.R2_ACCESS_KEY_ID!, secretAccessKey: env.R2_SECRET_ACCESS_KEY! } });
  await s3.send(new ListObjectsV2Command({ Bucket: env.R2_BUCKET ?? 'news-feed', MaxKeys: 1 }));
  return `bucket "${env.R2_BUCKET ?? 'news-feed'}" reachable`;
});

await check('OpenRouter (optional)', ['OPENROUTER_API_KEY'], async () => {
  const r = await fetch('https://openrouter.ai/api/v1/key', { headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY}` } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return 'key accepted';
});

for (const [n, s, d] of results) console.log(`${s.padEnd(8)} ${n}: ${d}`);
if (results.some(r => r[1] === 'FAIL')) process.exitCode = 1;
