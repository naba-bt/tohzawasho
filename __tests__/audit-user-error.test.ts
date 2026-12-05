import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-request-id": "req-abc12345" }) }));

import { AuditError } from "@/lib/audit/envelope";
import { SAVE_FAILED, TRY_AGAIN_BUSY, userError } from "@/lib/audit/user-error";

// What a cashier reads when a save fails: one plain sentence, never a database message or an audit code.
describe("userError", () => {
  const quiet = () => vi.spyOn(console, "error").mockImplementation(() => undefined);

  it("hides a refused audit event behind one sentence, and logs it with the request id and without the payload", () => {
    const spy = quiet();
    return userError(new AuditError("bad_id", "payment.record"), "Failed to record payment").then((text) => {
      expect(text).toBe(SAVE_FAILED);
      expect(text).not.toMatch(/audit|bad_id/i);
      const line = JSON.parse(String(spy.mock.calls[0][0]));
      expect(line).toMatchObject({ level: "error", requestId: "req-abc12345" });
      spy.mockRestore();
    });
  });

  it("hides a database error (any SQLSTATE) and says 'busy' for a lock timeout, a deadlock or a serialization failure", async () => {
    const spy = quiet();
    const pg = (code: string, message: string) => Object.assign(new Error(message), { code, severity: "ERROR" });
    expect(await userError(pg("23503", 'insert or update on table "audit_log" violates foreign key constraint'), "x")).toBe(SAVE_FAILED);
    expect(await userError(pg("42P01", 'relation "audit_log" does not exist'), "x")).toBe(SAVE_FAILED);
    for (const code of ["55P03", "40P01", "40001"]) expect(await userError(pg(code, "canceling statement due to lock timeout"), "x")).toBe(TRY_AGAIN_BUSY);
    spy.mockRestore();
  });

  it("passes on a message the application wrote for people, and uses the fallback for something that is not an Error", async () => {
    expect(await userError(new Error("Payment not found"), "Failed")).toBe("Payment not found");
    expect(await userError("boom", "Failed to record payment")).toBe("Failed to record payment");
    expect(await userError(undefined, "Failed to record payment")).toBe("Failed to record payment");
  });
});
