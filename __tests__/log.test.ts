import { afterEach, describe, expect, it, vi } from "vitest";
import { log, logLine, requestIdOf } from "@/lib/log";

describe("lib/log", () => {
  afterEach(() => vi.restoreAllMocks());

  it("writes one JSON line with level, msg and the ids it was given", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    log.info("password reset completed", { requestId: "req-12345678", actorId: "a1", businessId: "b1" });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(spy.mock.calls[0][0] as string)).toEqual({ level: "info", msg: "password reset completed", requestId: "req-12345678", actorId: "a1", businessId: "b1" });
  });

  it("sends errors to stderr and warnings to warn", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    log.error("login failed", { error: new Error("boom") });
    log.warn("slow");
    expect(JSON.parse(err.mock.calls[0][0] as string)).toEqual({ level: "error", msg: "login failed", error: "boom" });
    expect(JSON.parse(warn.mock.calls[0][0] as string)).toEqual({ level: "warn", msg: "slow" });
  });

  it("leaves out network metadata, typed secrets and e-mail addresses, at the top and one level down", () => {
    const line = logLine("info", "x", {
      ip: "203.0.113.1",
      userAgent: "ua",
      password: "pw",
      otp: "123456",
      token: "t",
      email: "a@b.test",
      detail: { ip: "1.2.3.4", password: "pw", count: 3, note: "ok" },
    });
    expect(line).toEqual({ level: "info", msg: "x", detail: { count: 3, note: "ok" } });
    expect(JSON.stringify(line)).not.toMatch(/203\.0\.113|pw|123456|a@b\.test/);
  });

  it("drops nulls, undefined, functions and deeper nesting, and clips long text", () => {
    const line = logLine("info", "y", { a: null, b: undefined, c: () => 1, d: { e: { f: 1 } }, long: "z".repeat(900) });
    expect(line).toMatchObject({ level: "info", msg: "y", d: {} });
    expect(line).not.toHaveProperty("a");
    expect(line).not.toHaveProperty("c");
    expect((line.long as string).length).toBeLessThan(600);
  });

  it("reads the request id from the headers", () => {
    expect(requestIdOf(new Headers({ "x-request-id": "abc-12345678" }))).toBe("abc-12345678");
    expect(requestIdOf(new Headers())).toBeNull();
  });
});
