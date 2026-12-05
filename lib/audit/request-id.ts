// lib/audit/request-id.ts
// The id that ties the audit rows of one request to its log lines. proxy.ts sets it on the forwarded request and on the
// response; lib/audit/context.ts reads it. An id that arrives from outside (a reverse proxy, or a client) is reused only
// when it has a safe shape, because it ends up in the database and in log lines. Pure.
export const REQUEST_ID_HEADER = "x-request-id";
const SAFE = /^[A-Za-z0-9._-]{8,64}$/;

export function requestIdFrom(incoming: string | null | undefined): string {
  return incoming && SAFE.test(incoming) ? incoming : crypto.randomUUID();
}
