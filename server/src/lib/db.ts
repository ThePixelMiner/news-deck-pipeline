import pg from 'pg';
import { config } from './config.js';

export const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 5, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 15000 });

export async function q<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []): Promise<T[]> {
  const res = await pool.query<T>(text, params);
  return res.rows;
}

export const toVector = (v: number[]) => `[${v.join(',')}]`;
