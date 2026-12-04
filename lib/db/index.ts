// lib/db/index.ts
import { Pool, PoolClient, QueryResultRow, types } from "pg";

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
  // Push notifications go out as soon as they are written (lib/jobs/outbox-listener.ts). The listener starts with the
  // app server's first database connection, so it runs from the first request on (the tick calls the app every
  // minute, so a server never waits long for one). Not from instrumentation.ts: importing the app's server modules
  // there makes the dev server rebuild and reload every open page in a loop. Only inside the Next.js server (tests
  // and scripts have no NEXT_RUNTIME), never during `next build`; starting it again is a no-op.
  pool.on("connect", () => {
    if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
    import("@/lib/jobs/outbox-listener")
      .then((listener) => listener.startOutboxListener())
      .catch((error) => console.error("[outbox] could not start the listener:", (error as Error).message));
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

// Run `fn` in one transaction on one connection: COMMIT when it returns, ROLLBACK when it throws.
//
// Keep `fn` short and database-only. The pool has 10 connections, so nothing slow (a network call, a
// push, another pool query) may run while a transaction is open, and a row lock held here makes every
// other change to that row wait. A wait longer than `lockTimeoutMs` fails with Postgres error 55P03
// instead of queueing without limit.
export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
  options: { lockTimeoutMs?: number } = {},
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL lock_timeout = ${Math.trunc(options.lockTimeoutMs ?? 5000)}`);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
