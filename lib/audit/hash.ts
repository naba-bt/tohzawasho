// lib/audit/hash.ts
// The one keyed hash behind everything in the audit log that is derived from text somebody typed or from an address:
// the 8-character identifier prefix on a failed sign-in, and the repeatable event ids (one row per lockout, per refusal).
//
// Keyed (HMAC-SHA-256), not a plain SHA-256: a plain hash of an e-mail address, an address or a pasted password can be
// checked against a wordlist by anyone who can read the table, a backup or an export, and a 128-bit id derived from
// `action|e-mail|time` would let them test a candidate address exactly. With a key that lives only on the server, the
// stored values group repeats and say nothing else.
//
// The key is AUDIT_HASH_KEY (any long random string, e.g. `openssl rand -hex 32`). When it is not set, one is derived from
// DATABASE_URL, which holds the database password and so is on the server and not in the data. Changing the key only
// changes how new values are written: older rows stay as they are, and a lockout that spans the change may be shown twice.
import { createHmac } from "node:crypto";

let cached: { source: string; key: Buffer } | undefined;

function key(): Buffer {
  const source = process.env.AUDIT_HASH_KEY || `database:${process.env.DATABASE_URL ?? ""}`;
  if (cached?.source !== source) {
    cached = { source, key: createHmac("sha256", "tzs-audit-hash-v1").update(source).digest() };
  }
  return cached.key;
}

/** HMAC-SHA-256 of `text` under the server's key, in `domain` so one use of the key cannot stand in for another. Hex. */
export const keyedHash = (domain: "identifier" | "event-id", text: string): string =>
  createHmac("sha256", key()).update(`${domain}\u0000${text}`).digest("hex");
