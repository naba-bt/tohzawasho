import { describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { z } from "zod";

// GET /api/table-session first asks whether the visit this tab recorded has ended (plan next-party 3.8). If that one
// check fails, the read must go on as if the tab had recorded nothing, not fail as a whole (review of #170).

vi.mock("@/lib/sessions/visit", () => ({
  readRecordedVisit: vi.fn(async () => {
    throw new Error("connection timeout");
  }),
}));
vi.mock("@/lib/sessions/service", () => ({ readMemberView: vi.fn(async () => ({ state: "none" })) }));
vi.mock("@/lib/sessions/basket", () => ({ readBasket: vi.fn() }));
vi.mock("@/lib/sessions/table-order", () => ({ readTableOrder: vi.fn() }));
vi.mock("@/lib/sessions/resume", () => ({ readResumeOffer: vi.fn(async () => null) }));
vi.mock("@/lib/sessions/elsewhere", () => ({ readElsewhere: vi.fn(async () => []) }));
vi.mock("@/lib/sessions/http", () => ({
  failed: () => NextResponse.json({ ok: false, reason: "unavailable" }, { status: 503 }),
  findTableCookie: vi.fn(async () => undefined),
  isAnotherTablesCookie: () => false,
  movedTable: vi.fn(async () => null),
  otherTableCookies: () => [],
  reply: (body: unknown, status = 200) => NextResponse.json(body, { status }),
  uuid: z.string().uuid(),
}));

import { NextRequest } from "next/server";
import { GET } from "@/app/api/table-session/route";

const TABLE = "33333333-1111-0000-0000-000000000001";
const VISIT = "77777777-1111-0000-0000-000000000001";

describe("GET /api/table-session when the recorded-visit check fails", () => {
  it("answers the normal read instead of failing", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await GET(new NextRequest("http://test/api/table-session", { headers: { "X-Table-Id": TABLE, "X-Visit-Id": VISIT } }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ ok: true, view: { state: "none" } });
    expect(body.recordedVisit).toBeUndefined();
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });
});
