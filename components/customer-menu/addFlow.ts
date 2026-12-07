// Adding a dish to the shared list when the answer may get lost (audit F04, issue #121). Pure: the network and the wait
// are passed in, so a test can lose an answer on purpose.
//
// A press of Add makes up one key and sends it with the request. If no answer comes back (the connection dropped, or a
// server or gateway failed on the way), the dish may or may not be on the list. Asking again with the SAME key is safe
// either way: the server replies with the row it already made, or makes it once. A new press makes a new key, so two
// presses are still two portions.

import type { ApiResult } from "@/components/customer-menu/tableSessionApi";

export type AddBody = { menuItemId: string; sizeId: string; quantity: number; note: string | null; toGo?: true };

export const newRequestKey = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;

// A dropped connection, or a server or gateway that failed on the way: the add may or may not have happened.
const unknownAnswer = (r: ApiResult) => r.status === 0 || r.status >= 500;

/** Whether the server's answer settles what became of an add: anything but a lost connection or a failing server does. */
export const outcomeKnown = (r: ApiResult): boolean => !unknownAnswer(r);

export const RETRY_AFTER_MS = 1500;

export async function addDish(input: {
  post: (body: AddBody & { requestKey: string }) => Promise<ApiResult>;
  wait: (ms: number) => Promise<void>;
  body: AddBody;
  requestKey: string;
}): Promise<ApiResult> {
  const send = () => input.post({ ...input.body, requestKey: input.requestKey });
  const first = await send();
  if (!unknownAnswer(first)) return first;
  // One more try, with the same key. If this one is not answered either, the guest is told, and the list is read again
  // as soon as the connection is back, which shows whether the dish is there.
  await input.wait(RETRY_AFTER_MS);
  return send();
}
