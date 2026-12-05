// lib/audit/request-id.ts
// The id that ties the audit rows of one request to its log lines. proxy.ts sets it on the forwarded request and on the
// response; lib/audit/context.ts reads it. It is always made here, on the server: an id sent by a client (or a reverse
// proxy) is ignored, because a forensic id that anyone can choose could be picked to collide with, or to hide among,
// another request's rows. Pure.
export const REQUEST_ID_HEADER = "x-request-id";

export function newRequestId(): string {
  return crypto.randomUUID();
}
