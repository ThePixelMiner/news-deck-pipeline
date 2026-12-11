import { z } from 'zod';

const Env = z.object({
  DATABASE_URL: z.string(),
  // Gemini via AI Studio key: free tier for beta, pay-as-you-go after. Vertex has no free tier.
  GEMINI_API_KEY: z.string(),
  WRITE_MODEL: z.string().default('gemini-3.5-flash-lite'),
  EMBED_MODEL: z.string().default('gemini-embedding-001'),
  // Fallback when the Gemini free quota runs out: OpenRouter, pay-per-use from prepaid credit.
  OPENROUTER_API_KEY: z.string().optional(),
  OPENROUTER_MODEL: z.string().default('google/gemini-2.5-flash-lite'),
  MAX_WRITES_PER_TICK: z.coerce.number().default(12), // 12 per 15-min run ≈ 1,100 stories/day, inside the models' free daily quotas
  MIN_SOURCES: z.coerce.number().default(1), // 1 = single-source cards allowed (labelled "1 source" in the app)
  // Static feed on Cloudflare R2 (S3 API). Egress is free, so readers cost nothing.
  R2_ACCOUNT_ID: z.string(),
  R2_ACCESS_KEY_ID: z.string(),
  R2_SECRET_ACCESS_KEY: z.string(),
  R2_BUCKET: z.string().default('news-feed'),
  DISTRICTS: z.string().default('Madurai,Chennai,Coimbatore,Tiruchirappalli,Tirunelveli,Salem'),
  PUSH_DAILY_CAP: z.coerce.number().default(3),
  QUIET_START_HOUR: z.coerce.number().default(22), // 10 PM IST
  QUIET_END_HOUR: z.coerce.number().default(7),    // 7 AM IST
  ELECTION_SILENCE: z.enum(['on', 'off']).default('off'),
});

export const config = Env.parse(process.env);
