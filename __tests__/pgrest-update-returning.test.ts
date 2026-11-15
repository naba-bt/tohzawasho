import { beforeEach, describe, expect, it, vi } from "vitest";

// recordPayment marks an order paid with
//   update(...).eq(id).eq(business_id).eq(payment_status, "pending").select("id")
// and treats "no row came back" as "the order was not pending any more". That only works if the
// query layer turns this into one UPDATE ... RETURNING that applies the status filter, and answers
// an empty list (not an error) when nothing matched. This pins that behaviour.

const pool = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => ({ pool, query: vi.fn() }));

import { createDbClient } from "@/lib/db/pgrest";

const markPaid = () =>
  createDbClient()
    .from("orders")
    .update({ payment_status: "completed", updated_at: "2026-11-15T00:00:00Z" })
    .eq("id", "o1")
    .eq("business_id", "b1")
    .eq("payment_status", "pending")
    .select("id");

beforeEach(() => pool.query.mockReset());

describe("update with a status filter and select('id')", () => {
  it("is one UPDATE that only touches a pending order and returns the id", async () => {
    pool.query.mockResolvedValue({ rows: [{ id: "o1" }] });

    const result = await markPaid();

    expect(pool.query).toHaveBeenCalledTimes(1);
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toMatch(/^UPDATE "?orders"? SET /);
    expect(sql).toContain("RETURNING");
    // SET values first, then the three filters, status last.
    expect(params).toEqual(["completed", "2026-11-15T00:00:00Z", "o1", "b1", "pending"]);
    expect(sql).toMatch(/WHERE .*\$3.*AND.*\$4.*AND.*\$5/);
    expect(result.error).toBeNull();
    expect(result.data).toEqual([{ id: "o1" }]);
  });

  it("answers an empty list, not an error, when the order was no longer pending", async () => {
    pool.query.mockResolvedValue({ rows: [] });

    const result = await markPaid();

    expect(result.error).toBeNull();
    expect(result.data).toEqual([]);
  });
});
