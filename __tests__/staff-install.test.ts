import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/session", () => ({
  getContextByToken: vi.fn(async () => null),
  SESSION_COOKIE: "tzs_session",
}));

import { proxy } from "@/proxy";

// The installable staff app (plan 9.5 rule 6, phase 8a): the manifest and its icons must be real files the
// browser can read without a login, and must say what the install prompt needs.

const publicDir = path.join(process.cwd(), "public");
const manifest = JSON.parse(readFileSync(path.join(publicDir, "staff", "manifest.json"), "utf8"));

// PNG width and height are the two big-endian integers after the 8-byte signature and the IHDR header.
function pngSize(file: string) {
  const bytes = readFileSync(file);
  expect(bytes.subarray(1, 4).toString()).toBe("PNG");
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`;
}

describe("the staff app manifest", () => {
  it("opens the order screen as a standalone app", () => {
    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url).toBe("/owner-dashboard/order");
    expect(manifest.id).toBe(manifest.start_url);
    // the start page must be inside the scope, and the scope must include /login so an expired session
    // does not throw the app out into the browser
    expect(manifest.start_url.startsWith(manifest.scope)).toBe(true);
    expect("/login".startsWith(manifest.scope)).toBe(true);
    expect(manifest.name).toBeTruthy();
    expect(manifest.short_name.length).toBeLessThanOrEqual(12);
  });

  it("has every icon it lists, at the size it says, including a 192, a 512 and a maskable one", () => {
    const sizes = new Set<string>();
    for (const icon of manifest.icons) {
      expect(icon.src.startsWith("/staff/")).toBe(true);
      expect(pngSize(path.join(publicDir, icon.src))).toBe(icon.sizes);
      sizes.add(icon.sizes);
    }
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
    expect(manifest.icons.some((i: { purpose: string }) => i.purpose === "maskable")).toBe(true);
  });

  it("has the 180 px icon iPhones use for the Home Screen", () => {
    expect(pngSize(path.join(publicDir, "staff", "apple-touch-icon.png"))).toBe("180x180");
  });

  it("is served without a login, with its icons, because the browser reads it before anyone signs in", async () => {
    for (const file of ["/staff/manifest.json", "/staff/icon-192.png", "/staff/icon-512.png", "/staff/apple-touch-icon.png"]) {
      const response = await proxy(new NextRequest(`https://tohzawasho.com${file}`, { headers: { host: "tohzawasho.com" } }));
      expect(response.headers.get("location"), file).toBeNull();
    }
  });
});
