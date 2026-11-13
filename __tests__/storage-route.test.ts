import { beforeEach, describe, expect, it, vi } from "vitest";

// Licence documents are only for super-admins. The bucket name must be matched without regard
// to case, because on macOS and Windows "Business-Licenses" opens the same folder as
// "business-licenses" and used to skip the private-bucket check.

const state = vi.hoisted(() => ({
  ctx: null as { role: string } | null,
  read: [] as string[],
}));

vi.mock("@/lib/auth/session", () => ({
  getSessionContext: vi.fn(async () => state.ctx),
}));
vi.mock("fs", () => {
  const readFile = vi.fn(async (file: string) => {
    state.read.push(file);
    return Buffer.from("file");
  });
  return { promises: { readFile }, default: { promises: { readFile } } };
});

import { GET } from "@/app/storage/v1/object/public/[...path]/route";
import { resolveStoragePath } from "@/lib/storage/local";

const get = (...segments: string[]) =>
  GET(new Request("http://local/x"), { params: Promise.resolve({ path: segments }) });

beforeEach(() => {
  state.ctx = null;
  state.read = [];
});

describe("private bucket", () => {
  it.each(["business-licenses", "Business-Licenses", "BUSINESS-LICENSES"])(
    "hides %s from an anonymous request",
    async (bucket) => {
      const response = await get(bucket, "licence.pdf");

      expect(response.status).toBe(404);
      expect(state.read).toHaveLength(0);
    },
  );

  it("hides it from an owner", async () => {
    state.ctx = { role: "restaurant-owner" };
    expect((await get("Business-Licenses", "licence.pdf")).status).toBe(404);
  });

  it("serves it to a super-admin", async () => {
    state.ctx = { role: "super-admin" };
    expect((await get("Business-Licenses", "licence.pdf")).status).toBe(200);
  });

  it("serves public buckets to anyone", async () => {
    expect((await get("menu-items", "dish.png")).status).toBe(200);
  });
});

describe("resolveStoragePath", () => {
  it("maps every casing of a bucket to the same lowercase folder", () => {
    const lower = resolveStoragePath("business-licenses", "a.pdf");
    expect(lower).not.toBeNull();
    expect(resolveStoragePath("Business-Licenses", "a.pdf")).toBe(lower);
  });

  it("still rejects invalid buckets and traversal", () => {
    expect(resolveStoragePath("../etc", "a.pdf")).toBeNull();
    expect(resolveStoragePath("menu-items", "../a.pdf")).toBeNull();
  });
});
