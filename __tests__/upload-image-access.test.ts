import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Who may upload an image: menu photos by whoever may edit the menu (the owner, a restaurant admin, a waiter the owner
// allowed); logos and covers by the owner only; nobody else, and nobody signed out.

const state = vi.hoisted(() => ({
  user: { id: "u1" } as null | { id: string },
  context: null as null | { userId: string; role: string | null; businessId: string | null },
  grants: [] as string[],
  uploads: [] as string[],
}));

vi.mock("@/lib/auth/business", () => ({ getCurrentUserContext: async () => state.context }));
vi.mock("@/lib/auth/grants", () => ({ readGrants: async () => state.grants }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: { getUser: async () => ({ data: { user: state.user } }) },
    storage: {
      from: () => ({
        upload: async (path: string) => {
          state.uploads.push(path);
          return { data: { path }, error: null };
        },
        getPublicUrl: (path: string) => ({ data: { publicUrl: `http://files.test/${path}` } }),
      }),
    },
  }),
}));

import { POST } from "@/app/api/upload-image/route";

const png = Buffer.from("png").toString("base64");
const upload = (folderName: string) =>
  POST(
    new NextRequest("http://localhost:3000/api/upload-image", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fileName: "a.png", folderName, base64Content: png, contentType: "image/png" }),
    }),
  );
const asRole = (role: string | null, businessId: string | null = "biz-1") => {
  state.context = role ? { userId: "u1", role, businessId } : null;
};

beforeEach(() => {
  state.user = { id: "u1" };
  state.context = null;
  state.grants = [];
  state.uploads = [];
  vi.stubEnv("DELEGATED_PERMISSIONS_ENABLED", "true");
});

describe("upload-image", () => {
  it("lets the owner upload to every folder", async () => {
    asRole("restaurant-owner");
    for (const folder of ["menu-items", "logos", "covers"]) expect((await upload(folder)).status, folder).toBe(200);
  });

  it("lets the owner upload before a business exists (the first business setup)", async () => {
    asRole("restaurant-owner", null);
    expect((await upload("logos")).status).toBe(200);
  });

  it("goes by menu:edit alone for a dish photo: being the owner is not a second way in", async () => {
    asRole("restaurant-owner", null); // refused by the permission (there is no menu yet)
    expect((await upload("menu-items")).status).toBe(403);
    expect(state.uploads).toEqual([]);
  });

  it("refuses a folder it does not know, and stores nothing", async () => {
    asRole("restaurant-owner");
    expect((await upload("private")).status).toBe(400);
    expect(state.uploads).toEqual([]);
  });

  it("decides the same way for a form upload", async () => {
    const form = (folder: string) => {
      const body = new FormData();
      body.set("file", new File(["png"], "a.png", { type: "image/png" }));
      body.set("folder", folder);
      return POST(new NextRequest("http://localhost:3000/api/upload-image", { method: "POST", body }));
    };
    asRole("restaurant-admin");
    expect((await form("menu-items")).status).toBe(200);
    expect((await form("covers")).status).toBe(403);
    asRole("restaurant-owner", null);
    expect((await form("menu-items")).status).toBe(403);
    expect((await form("covers")).status).toBe(200);
    expect(state.uploads).toHaveLength(2);
  });

  it("lets a restaurant admin upload menu photos, and refuses it logos and covers", async () => {
    asRole("restaurant-admin");
    expect((await upload("menu-items")).status).toBe(200);
    expect((await upload("logos")).status).toBe(403);
    expect((await upload("covers")).status).toBe(403);
    expect(state.uploads).toHaveLength(1);
  });

  it("lets a waiter upload menu photos only once the owner has allowed menu editing", async () => {
    asRole("waiter");
    expect((await upload("menu-items")).status).toBe(403);
    state.grants = ["menu:edit"];
    expect((await upload("menu-items")).status).toBe(200);
    expect((await upload("logos")).status).toBe(403);
    expect(state.uploads).toHaveLength(1);
  });

  it("refuses kitchen, bar, platform roles and unknown roles", async () => {
    state.grants = ["menu:edit"];
    for (const role of ["kitchen", "bar", "super-admin", "platform-admin", "owner", null]) {
      asRole(role, role === "super-admin" || role === "platform-admin" ? null : "biz-1");
      expect((await upload("menu-items")).status, String(role)).toBe(403);
    }
    expect(state.uploads).toEqual([]);
  });

  it("refuses somebody signed out", async () => {
    state.user = null;
    asRole(null);
    expect((await upload("menu-items")).status).toBe(401);
  });
});
