// The table cookie value (plan 7.7): 32 random bytes, base64url. Only its SHA-256 hash is stored.

import { createHash, randomBytes } from "node:crypto";

export const TABLE_COOKIE = "tzs_table";

// A token handed to a phone BEFORE it starts an order or asks to join (see prepareIdentity in http.ts). Its name
// must not look like a table cookie's.
export const IDENTITY_COOKIE = "tzs_next";

/** The shape of a value newTableToken makes: 32 bytes, base64url. */
export const isTableToken = (value: string): boolean => /^[A-Za-z0-9_-]{43}$/.test(value);

export const newTableToken = (): string => randomBytes(32).toString("base64url");

export const hashTableToken = (token: string): string =>
  createHash("sha256").update(token).digest("hex");
