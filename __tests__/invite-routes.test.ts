import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

// The two invitation routes (phase 3b): the same-origin rule, the permission each route asks for, and that the role
// comes from the route and never from the body. The rules about who may invite whom are in invites-db.test.ts.

const mocks = vi.hoisted(() => ({
  permission: { ok: true as boolean, status: 403 },
  asked: [] as string[],
  create: vi.fn(),
  resend: vi.fn(),
  revoke: vi.fn(),
  deliver: vi.fn(async () => ({ sent: 0, failed: 0, dropped: 0, pruned: 0 })),
}));

vi.mock("@/lib/auth/roles", () => ({
  requirePermissionForRoute: async (permission: string) => {
    mocks.asked.push(permission);
    return mocks.permission.ok
      ? { ok: true, userId: "u1", businessId: "b1", role: "restaurant-owner" }
      : { ok: false, response: NextResponse.json({ success: false, error: "no" }, { status: mocks.permission.status }) };
  },
}));
vi.mock("@/lib/auth/invites", () => ({ createInvite: mocks.create, resendInvite: mocks.resend, revokeInvite: mocks.revoke }));
vi.mock("@/lib/auth/invite-delivery", () => ({ deliverInvites: mocks.deliver }));

import { POST as restaurantAdmin } from "@/app/api/invites/restaurant-admin/route";
import { POST as platformAdmin } from "@/app/api/invites/platform-admin/route";
import { isSameOrigin } from "@/lib/auth/origin";

const APP = "https://app.example.test";
const post = (url: string, body: unknown, headers: Record<string, string> = { origin: APP, host: "app.example.test" }) =>
  new NextRequest(`${APP}${url}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });

beforeEach(() => {
  process.env.NEXT_PUBLIC_APP_URL = APP;
  mocks.permission = { ok: true, status: 403 };
  mocks.asked = [];
  mocks.create.mockReset().mockResolvedValue({ ok: true, id: "i1", email: "a@b.test" });
  mocks.resend.mockReset().mockResolvedValue({ ok: true, id: "i1" });
  mocks.revoke.mockReset().mockResolvedValue({ ok: true, id: "i1" });
  mocks.deliver.mockClear();
});

describe("isSameOrigin", () => {
  const req = (headers: Record<string, string>) => new Request("https://x.test/api", { method: "POST", headers });
  it("accepts this site's own origin, by the public address or the host the request came to", () => {
    expect(isSameOrigin(req({ origin: APP }))).toBe(true);
    expect(isSameOrigin(req({ origin: "http://internal:3000", host: "internal:3000" }))).toBe(true);
  });
  it("refuses another site, a lookalike, a missing or unreadable Origin, and other schemes", () => {
    expect(isSameOrigin(req({ origin: "https://evil.example", host: "app.example.test" }))).toBe(false);
    expect(isSameOrigin(req({ origin: "https://app.example.test.evil.example" }))).toBe(false);
    expect(isSameOrigin(req({ origin: "null" }))).toBe(false);
    expect(isSameOrigin(req({ origin: "not a url" }))).toBe(false);
    expect(isSameOrigin(req({ origin: "file://app.example.test" }))).toBe(false);
    expect(isSameOrigin(req({}))).toBe(false);
  });
});

describe("POST /api/invites/restaurant-admin", () => {
  it("refuses another site's request before anything else, signed in or not", async () => {
    const response = await restaurantAdmin(post("/api/invites/restaurant-admin", { action: "create", email: "a@b.test" }, { origin: "https://evil.example" }));
    expect(response.status).toBe(403);
    expect(mocks.asked).toEqual([]);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("refuses a request with no Origin header", async () => {
    const response = await restaurantAdmin(post("/api/invites/restaurant-admin", { action: "create", email: "a@b.test" }, {}));
    expect(response.status).toBe(403);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("asks for restaurant-admin:manage and passes the refusal through (401 signed out, 403 wrong role)", async () => {
    mocks.permission = { ok: false, status: 401 };
    expect((await restaurantAdmin(post("/api/invites/restaurant-admin", { action: "create", email: "a@b.test" }))).status).toBe(401);
    mocks.permission = { ok: false, status: 403 };
    expect((await restaurantAdmin(post("/api/invites/restaurant-admin", { action: "revoke", id: "i1" }))).status).toBe(403);
    expect(mocks.asked).toEqual(["restaurant-admin:manage", "restaurant-admin:manage"]);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it("the role comes from the route: a role or restaurant in the body is ignored", async () => {
    const response = await restaurantAdmin(post("/api/invites/restaurant-admin", { action: "create", email: "a@b.test", role: "platform-admin", businessId: "other" }));
    expect(response.status).toBe(200);
    expect(mocks.create).toHaveBeenCalledWith({ userId: "u1", role: "restaurant-owner", businessId: "b1" }, { email: "a@b.test", role: "restaurant-admin" });
    expect(mocks.deliver).toHaveBeenCalled(); // the mail goes at once
  });

  it("resend and revoke take the id; revoke sends no mail", async () => {
    expect((await restaurantAdmin(post("/api/invites/restaurant-admin", { action: "resend", id: "i1" }))).status).toBe(200);
    expect(mocks.resend).toHaveBeenCalledWith(expect.anything(), "i1");
    expect(mocks.deliver).toHaveBeenCalledTimes(1);
    expect((await restaurantAdmin(post("/api/invites/restaurant-admin", { action: "revoke", id: "i1" }))).status).toBe(200);
    expect(mocks.revoke).toHaveBeenCalledWith(expect.anything(), "i1");
    expect(mocks.deliver).toHaveBeenCalledTimes(1);
  });

  it("answers 400 for an unknown action, a missing id, or a body that is not JSON; and passes the service's reason on", async () => {
    for (const body of [{ action: "delete", id: "i1" }, { action: "revoke" }, { action: "resend", id: 5 }, {}, null, "text"]) {
      expect((await restaurantAdmin(post("/api/invites/restaurant-admin", body))).status, JSON.stringify(body)).toBe(400);
    }
    mocks.create.mockResolvedValue({ ok: false, error: "This email already has an open invitation." });
    const refused = await restaurantAdmin(post("/api/invites/restaurant-admin", { action: "create", email: "a@b.test" }));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ success: false, error: "This email already has an open invitation." });
    expect(mocks.deliver).not.toHaveBeenCalled();
  });

  it("a mail that cannot be sent right now does not fail the request (it stays queued)", async () => {
    mocks.deliver.mockRejectedValueOnce(new Error("smtp down"));
    expect((await restaurantAdmin(post("/api/invites/restaurant-admin", { action: "create", email: "a@b.test" }))).status).toBe(200);
  });
});

describe("POST /api/invites/platform-admin", () => {
  it("asks for platform-admin:manage and invites a platform admin whatever the body says", async () => {
    await platformAdmin(post("/api/invites/platform-admin", { action: "create", email: "a@b.test", role: "restaurant-admin" }));
    expect(mocks.asked).toEqual(["platform-admin:manage"]);
    expect(mocks.create).toHaveBeenCalledWith(expect.anything(), { email: "a@b.test", role: "platform-admin" });
  });

  it("is refused for another site's request", async () => {
    expect((await platformAdmin(post("/api/invites/platform-admin", { action: "create", email: "a@b.test" }, { origin: "https://evil.example" }))).status).toBe(403);
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
