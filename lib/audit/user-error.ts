// lib/audit/user-error.ts
// What a person at the till or the tables is told when a save fails. A failed audit write fails the whole change (it is
// written in the same transaction, so nothing was saved), and the raw error behind it is a database message or an internal
// code that means nothing to a cashier and tells a stranger how the system is built. The detail goes to the log, with the
// request id that the audit rows of the same request carry; the person gets one plain sentence.
//
// An Error the application threw on purpose ("Payment not found", "Table number already exists") is already written for
// people and is passed through unchanged. Anything from the database, and any refusal of the audit recorder, is not.
import { headers } from "next/headers";
import { AuditError } from "@/lib/audit/envelope";
import { log } from "@/lib/log";
import { REQUEST_ID_HEADER } from "@/lib/audit/request-id";

export const SAVE_FAILED = "Could not save this change, so nothing was changed. Please try again.";
export const TRY_AGAIN_BUSY = "This is busy right now. Please try again in a moment.";

const sqlState = (error: unknown): string | null => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : null;
};

// lock_not_available, serialization_failure, deadlock_detected: another request had the row, nothing is wrong
const BUSY = new Set(["55P03", "40001", "40P01"]);

/** The sentence to show for `error`, after logging it. `fallback` is for a value that is not an Error at all. */
export async function userError(error: unknown, fallback: string): Promise<string> {
  let requestId: string | null = null;
  try {
    requestId = (await headers()).get(REQUEST_ID_HEADER);
  } catch {
    // outside a request (a script, a test): the line simply has no request id
  }
  const code = sqlState(error);
  if (error instanceof AuditError || code) {
    log.error(error instanceof AuditError ? "audit write refused, change not saved" : "database error, change not saved", { requestId, error, ...(code ? { sqlState: code } : {}) });
    return code && BUSY.has(code) ? TRY_AGAIN_BUSY : SAVE_FAILED;
  }
  return error instanceof Error ? error.message : fallback;
}
