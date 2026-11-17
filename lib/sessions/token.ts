// The table cookie value (plan 7.7): 32 random bytes, base64url. Only its SHA-256 hash is stored.

import { createHash, randomBytes } from "node:crypto";

export const TABLE_COOKIE = "tzs_table";

export const newTableToken = (): string => randomBytes(32).toString("base64url");

export const hashTableToken = (token: string): string =>
  createHash("sha256").update(token).digest("hex");
