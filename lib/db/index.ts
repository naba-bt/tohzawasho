// lib/db/index.ts
import { Pool, QueryResultRow, types } from "pg";

// Return the same JS types the Supabase client did, so existing code keeps working:
// numeric/bigint as numbers (pg defaults to strings), timestamptz as ISO strings.
types.setTypeParser(1700, (v) => parseFloat(v));
types.setTypeParser(20, (v) => parseInt(v, 10));
types.setTypeParser(1184, (v) => new Date(v).toISOString());

// Reuse one pool across Next.js dev hot reloads.
const globalForPg = globalThis as unknown as { pgPool?: Pool };

export const pool =
  globalForPg.pgPool ??
  new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 10,
  });

// An idle client can be dropped (database restart, network blip). Without a listener that is an
// uncaught exception; log it and let the pool open a new connection on the next query.
if (!globalForPg.pgPool) {
  pool.on("error", (error) => {
    console.error("Postgres pool: idle client error", error.message);
  });
}

if (process.env.NODE_ENV !== "production") globalForPg.pgPool = pool;

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<T[]> {
  const result = await pool.query<T>(text, params);
  return result.rows;
}

export async function queryOne<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<T | null> {
  const rows = await query<T>(text, params);
  return rows[0] ?? null;
}
