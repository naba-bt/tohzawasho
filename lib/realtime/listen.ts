// lib/realtime/listen.ts
// One Postgres LISTEN connection that stays alive (plan "staff notifications", finding E1). The three realtime
// channels (order_changes, session_changes, station_events) and the outbox worker's wake-up (outbox_new) each keep
// one of these per server process.
//
// A LISTEN connection can die without an error: a NAT or a Docker network that drops an idle TCP connection leaves a
// socket that "listens" and hears nothing, until the server restarts. So the socket has TCP keep-alive on, and a
// small query every HEALTH_MS proves the connection still answers; when it does not, the connection is closed and
// opened again. Signals sent while it was down are lost (Postgres does not keep them), so `onConnect` tells the
// caller whether this was a REconnect, and the caller makes the screens read again (see resync.ts).
//
// Starting has a deadline too (STARTUP_MS): a server that accepts the TCP connection but never finishes the handshake,
// or never answers LISTEN, would otherwise leave this listener waiting for ever, never retrying (#146 review).

import { Client } from "pg";

export const HEALTH_MS = 30_000;
const HEALTH_TIMEOUT_MS = 5_000;
export const STARTUP_MS = 10_000;
const MAX_BACKOFF_MS = 15_000;

export type ListenOptions = {
  /** The channel name, as in LISTEN <channel>. */
  channel: string;
  /** For the logs. */
  label: string;
  /** Called for every signal on the channel, with its payload ("" when it has none). */
  onNotification: (payload: string) => void;
  /** Called after every successful connect; `reconnected` is false the first time. */
  onConnect?: (reconnected: boolean) => void;
  /** Keep (re)connecting only while this is true. Default: always. */
  wanted?: () => boolean;
  healthMs?: number;
  /** How long connecting and LISTEN may take before this try is given up and retried. */
  startupMs?: number;
  /** Replaceable for tests. */
  connectionString?: () => string | undefined;
};

export type Listener = {
  /** Connect if not connected (or connecting). Safe to call often. */
  start: () => void;
  /** Close for good: no reconnect. */
  stop: () => Promise<void>;
  isConnected: () => boolean;
};

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timed out")), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export function createListener(options: ListenOptions): Listener {
  const wanted = options.wanted ?? (() => true);
  const healthMs = options.healthMs ?? HEALTH_MS;
  const startupMs = options.startupMs ?? STARTUP_MS;
  const connectionString = options.connectionString ?? (() => process.env.DATABASE_URL);

  let client: Client | null = null;
  let starting = false;
  let stopped = false;
  let attempt = 0;
  let everConnected = false;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let healthTimer: NodeJS.Timeout | null = null;

  const scheduleReconnect = () => {
    if (stopped || reconnectTimer || !wanted()) return;
    const delay = Math.min(1000 * 2 ** attempt, MAX_BACKOFF_MS);
    attempt++;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
    reconnectTimer.unref?.();
  };

  const connect = async () => {
    if (stopped || client || starting) return;
    starting = true;
    // Named, so `SELECT * FROM pg_stat_activity WHERE application_name LIKE 'tzs-listen:%'` finds the listeners.
    // connectionTimeoutMillis: pg closes the socket and fails connect() if the handshake is not done in time.
    const c = new Client({
      connectionString: connectionString(),
      keepAlive: true,
      application_name: `tzs-listen:${options.channel}`,
      connectionTimeoutMillis: startupMs,
    });
    let dropped = false;
    // Error then end, or a failed health check then end: whichever comes first closes this client, once.
    const drop = () => {
      if (dropped) return;
      dropped = true;
      if (healthTimer && client === c) {
        clearInterval(healthTimer);
        healthTimer = null;
      }
      if (client === c) client = null;
      c.removeAllListeners();
      // A late 'error' from a client nobody listens to any more would otherwise crash the process.
      c.on("error", () => {});
      c.end().catch(() => {});
      scheduleReconnect();
    };

    c.on("notification", (m) => {
      if (m.channel !== options.channel) return;
      try {
        options.onNotification(m.payload ?? "");
      } catch (e) {
        console.error(`[${options.label}] notification handler failed:`, e);
      }
    });
    c.on("error", (e) => {
      console.error(`[${options.label}] listen connection error:`, e.message);
      drop();
    });
    c.on("end", drop);

    try {
      await c.connect();
      // A LISTEN that never answers fails here; drop() then ends the client, which closes a socket with a query on it.
      await withTimeout(c.query(`LISTEN ${options.channel}`), startupMs);
      if (dropped) return;
      if (stopped) {
        drop();
        return;
      }
      client = c;
      attempt = 0;
      const reconnected = everConnected;
      everConnected = true;
      healthTimer = setInterval(() => {
        withTimeout(c.query("SELECT 1"), HEALTH_TIMEOUT_MS).catch((e) => {
          console.error(`[${options.label}] listen connection stopped answering:`, (e as Error).message);
          drop();
        });
      }, healthMs);
      healthTimer.unref?.();
      if (reconnected) console.log(`[${options.label}] listening again`);
      try {
        options.onConnect?.(reconnected);
      } catch (e) {
        console.error(`[${options.label}] connect handler failed:`, e);
      }
    } catch (e) {
      console.error(`[${options.label}] could not start listening:`, (e as Error).message);
      drop();
    } finally {
      starting = false;
    }
  };

  return {
    start: () => {
      if (!stopped) void connect();
    },
    stop: async () => {
      stopped = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      if (healthTimer) clearInterval(healthTimer);
      healthTimer = null;
      const c = client;
      client = null;
      if (c) {
        c.removeAllListeners();
        c.on("error", () => {});
        await c.end().catch(() => {});
      }
    },
    isConnected: () => client !== null,
  };
}
