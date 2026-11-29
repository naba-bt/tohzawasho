// lib/sessions/waiter-call-http.ts
// The phone's call keys (plan "staff notifications", 5.4; the two-tab race answered in revision 3). The same scheme as
// #140's start and join identities (prepareIdentity in http.ts):
//
// - a phone gets a key BEFORE it calls (POST /call-identity creates nothing), so a lost answer to the call itself can
//   never leave a call no phone can claim;
// - every key has a cookie NAME of its own, tzs_call_<table>_<random>, and a name never gets another value: two tabs
//   that ask for a key at the same moment are given two, and a late answer adds a key instead of replacing one;
// - the server recognises the phone by ANY of its keys (the newest MAX_CALL_KEYS);
// - asking again hands back the oldest key, so tabs converge on one.
//
// The keys are their own cookies, separate from the table session's: a guest who calls first and joins the table's order
// later keeps the same keys. httpOnly, and only their SHA-256 hashes are stored. They hold no name.

import type { NextRequest } from "next/server";
import { randomBytes } from "node:crypto";
import { cookieOptions, reply, secureCookies } from "@/lib/sessions/http";
import { hashTableToken, isTableToken, newTableToken } from "@/lib/sessions/token";

export const CALL_COOKIE = "tzs_call";
const MAX_CALL_KEYS = 10;
const ISSUED_NAME = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})_[0-9a-f]{12}$/i;

const prefix = () => `${secureCookies() ? "__Host-" : ""}${CALL_COOKIE}_`;

type CallKey = { name: string; key: string };

/** This phone's call keys for a table, oldest first (the order the browser sends them), at most MAX_CALL_KEYS. */
export function callKeysOf(request: NextRequest, tableId: string): CallKey[] {
  const start = prefix();
  return request.cookies
    .getAll()
    .flatMap((c) => {
      if (!c.name.startsWith(start)) return [];
      const table = ISSUED_NAME.exec(c.name.slice(start.length))?.[1];
      return table && table.toLowerCase() === tableId.toLowerCase() && isTableToken(c.value) ? [{ name: c.name, key: c.value }] : [];
    })
    .slice(-MAX_CALL_KEYS);
}

/** The hashes the service knows the phone by, oldest first. */
export const callKeyHashes = (request: NextRequest, tableId: string): string[] => callKeysOf(request, tableId).map((k) => hashTableToken(k.key));

/**
 * POST /call-identity: give the phone the key its call will use. Nothing is created. The oldest key it already holds is
 * set again (it stays, under its own name); a phone with none gets a new one under a new name.
 */
export function prepareCallIdentity(request: NextRequest, tableId: string) {
  const held = callKeysOf(request, tableId)[0];
  const response = reply({ ok: true });
  response.cookies.set(held?.name ?? `${prefix()}${tableId}_${randomBytes(6).toString("hex")}`, held?.key ?? newTableToken(), cookieOptions());
  return response;
}
