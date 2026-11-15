import { beforeEach, describe, expect, it, vi } from "vitest";

// The container health check calls this route: it must only say "ok" when a query succeeds,
// otherwise a wrong DATABASE_URL would pass the check and skip the deploy rollback.

const db = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => db);

import { GET } from "@/app/api/health/route";

beforeEach(() => {
  db.query.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("GET /api/health", () => {
  it("returns 200 when the database answers", async () => {
    db.query.mockResolvedValue([{ "?column?": 1 }]);

    const response = await GET();

    expect(db.query).toHaveBeenCalledWith("SELECT 1");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("returns 503, without the error text, when the database is unreachable", async () => {
    db.query.mockRejectedValue(new Error('password authentication failed for user "x"'));

    const response = await GET();

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false });
  });
});
