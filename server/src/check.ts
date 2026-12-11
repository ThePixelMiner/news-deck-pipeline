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
  const texts = [
    'Heavy rain lashes Chennai, schools shut on Friday',            // 0
    'சென்னையில் கனமழை: வெள்ளிக்கிழமை பள்ளிகளுக்கு விடுமுறை',            // 1 same, Tamil
    'Schools closed in Chennai as heavy rain continues',            // 2 same, English
    'India beat Australia by 6 wickets in the second Test',          // 3 different
    'Madurai corporation to widen roads near Meenakshi temple',      // 4 different, local
    'சென்னை மெட்ரோ இரண்டாம் கட்ட பணிகள் தாமதம்',                    // 5 different, Tamil
  ];
  const v = await embedLocal(texts);
  const cos = (x: number[], y: number[]) => x.reduce((s, n, i) => s + n * y[i], 0).toFixed(2);
  return `same EN/TA ${cos(v[0], v[1])}, same EN/EN ${cos(v[0], v[2])}, diff ${cos(v[0], v[3])} ${cos(v[0], v[4])} ${cos(v[0], v[5])} ${cos(v[1], v[5])}`;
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
