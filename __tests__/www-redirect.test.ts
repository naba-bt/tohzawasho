import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/session", () => ({
  getContextByToken: vi.fn(),
  SESSION_COOKIE: "tzs_session",
}));

import { proxy } from "@/proxy";

describe("www redirects behind a reverse proxy", () => {
  it("removes the internal port and preserves the path and query", async () => {
    const request = new NextRequest(
      "https://www.tohzawasho.com:3000/login?next=%2Fowner-dashboard",
      { headers: { host: "www.tohzawasho.com" } },
    );

    const response = await proxy(request);

    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(
      "https://tohzawasho.com/login?next=%2Fowner-dashboard",
    );
  });

  it("preserves an explicit public port", async () => {
    const request = new NextRequest("http://www.example.test:3000/about", {
      headers: { host: "www.example.test:8080" },
    });

    const response = await proxy(request);

    expect(response.headers.get("location")).toBe(
      "http://example.test:8080/about",
    );
  });

  it("serves the apex domain without a canonical redirect", async () => {
    const request = new NextRequest("https://tohzawasho.com:3000/login", {
      headers: { host: "tohzawasho.com" },
    });

    const response = await proxy(request);

    expect(response.headers.get("location")).toBeNull();
  });
});
