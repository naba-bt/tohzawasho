// Getting a place at the table: starting its order, or asking to join it. The answer to that request is what
// tells the phone who it is, and an answer can be lost, so the phone is given its identity first and only then
// asks (see /api/t/[token]/identity). Pure apart from the call passed in, so a test can use a fake one.

import { isAtTable, type ApiResult } from "./tableSessionApi";

type Post = (path: string, method: "POST", body: unknown) => Promise<ApiResult>;

/** Start or join, once the phone holds its identity. If that first step fails, nothing else is sent. */
export async function askForPlace(
  api: Post,
  tableToken: string,
  kind: "draft" | "join",
  nickname: string,
  // The phone answered Yes to "New at Table 1?": start a group of its own beside the one that has finished eating
  // (the server decides again).
  newGroup = false,
  // The phone answered "I'm new here" to a draft that looked left behind (the server decides again).
  newHere = false,
): Promise<ApiResult> {
  const base = `/api/t/${encodeURIComponent(tableToken)}`;
  const ready = await api(`${base}/identity`, "POST", {});
  if (!ready.ok) return ready;
  return api(
    `${base}/${kind}`,
    "POST",
    newGroup && kind === "draft" ? { nickname, newGroup: true } : newHere && kind === "join" ? { nickname, newHere: true } : { nickname },
  );
}

/** The server says this phone already has what it asked for: an earlier try went through. */
export const alreadyAsked = (reason: string | undefined): boolean => reason === "already_member" || reason === "already_waiting";

/** Where that leaves the phone, going by a fresh look at the table: in, waiting to be let in, or neither. */
export function placeNow(view: { state: string; tableId?: string; waiting?: boolean } | undefined, tableId: string): "seated" | "waiting" | null {
  if (isAtTable(view, tableId)) return "seated";
  return view?.state === "visitor" && view.waiting === true ? "waiting" : null;
}
