import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

// The export route (docs/plans/audit-logging.md, 9.2): who gets in, what it answers, what a successful download looks like.

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  exportActivity: vi.fn(),
}));
vi.mock("@/lib/auth/roles", () => ({ requirePermissionForRoute: mocks.guard }));
vi.mock("@/lib/audit/viewer", () => ({ auditViewerFor: async (g: { role: string }) => ({ role: g.role, businessId: null, grants: [] }) }));
vi.mock("@/lib/audit/context", () => ({ auditContextFrom: async () => ({}) }));
vi.mock("@/lib/audit/export", () => ({ exportActivity: mocks.exportActivity }));

import { POST } from "../app/api/admin/activity/export/route";

const post = (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return new Request("http://localhost/api/admin/activity/export", { method: "POST", body: form });
};

beforeEach(() => {
  process.env.AUDIT_LOG_UI_ENABLED = "true";
  mocks.guard.mockResolvedValue({ ok: true, userId: "u", businessId: "", role: "super-admin" });
  mocks.exportActivity.mockResolvedValue({ ok: true, csv: "﻿a\r\n", rows: 1, capped: false });
});
afterEach(() => {
  delete process.env.AUDIT_LOG_UI_ENABLED;
  vi.clearAllMocks();
});

describe("POST /api/admin/activity/export", () => {
  it("answers with the guard's refusal and exports nothing", async () => {
    mocks.guard.mockResolvedValue({ ok: false, response: NextResponse.json({ success: false }, { status: 403 }) });
    expect((await POST(post({ from: "2026-01-01", to: "2026-01-02" }))).status).toBe(403);
    expect(mocks.exportActivity).not.toHaveBeenCalled();
  });

  it("does not exist while the Activity pages are off", async () => {
    delete process.env.AUDIT_LOG_UI_ENABLED;
    expect((await POST(post({ from: "2026-01-01", to: "2026-01-02" }))).status).toBe(404);
    expect(mocks.exportActivity).not.toHaveBeenCalled();
  });

  it("is refused for a viewer the export refuses (a platform admin with audit view), without a file", async () => {
    mocks.guard.mockResolvedValue({ ok: true, userId: "u", businessId: "", role: "platform-admin" });
    mocks.exportActivity.mockResolvedValue({ ok: false, error: "forbidden" });
    const res = await POST(post({ from: "2026-01-01", to: "2026-01-02" }));
    expect(res.status).toBe(403);
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it("asks for a range when there is none, even though the form fields are missing", async () => {
    mocks.exportActivity.mockResolvedValue({ ok: false, error: "range_required" });
    const res = await POST(post({}));
    expect(res.status).toBe(400);
    expect(mocks.exportActivity.mock.calls[0][2]).toMatchObject({ from: "", to: "" });
  });

  it("sends the file as a download with fixed headers and a name with no user input", async () => {
    const res = await POST(post({ from: "2026-01-01", to: "2026-01-31", group: "menu", where: "x'; DROP" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="activity-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(res.headers.get("x-export-rows")).toBe("1");
    // a hand-written `where` is validated like the page's: a non-uuid is dropped
    expect(mocks.exportActivity.mock.calls[0][2]).toMatchObject({ where: "all", group: "menu", category: "audit" });
  });

  it("answers 500 without the cause when the record cannot be written", async () => {
    mocks.exportActivity.mockRejectedValue(new Error("relation audit_log does not exist"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await POST(post({ from: "2026-01-01", to: "2026-01-02" }));
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("audit_log");
  });
});
