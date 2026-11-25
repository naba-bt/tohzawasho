import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attempt,
  isStaleActionError,
  isStaleBuild,
  markStaleBuild,
  noteIfStale,
  resetStaleBuildForTests,
  subscribeStaleBuild,
} from "@/lib/client/stale-build";

// A staff page that was open across a deploy (audit F01, issue #98): the one place that recognises the error
// Next throws when the server does not know an action id, and remembers that the page is out of date.

afterEach(resetStaleBuildForTests);

const unrecognized = () => {
  const e = new Error('Server Action "4071250255223cf070d479e591671b1462071e3fab" was not found on the server. \nRead more: https://nextjs.org/docs/messages/failed-to-find-server-action');
  e.name = "UnrecognizedActionError";
  return e;
};

describe("recognising the old-build error", () => {
  it("knows Next's UnrecognizedActionError by name", () => {
    expect(isStaleActionError(unrecognized())).toBe(true);
  });

  it("knows it by its text when the name was lost (a wrapped or minified copy)", () => {
    expect(isStaleActionError(new Error('Server Action "40ab" was not found on the server.'))).toBe(true);
    expect(isStaleActionError({ message: 'Server Action "40ab" was not found on the server.' })).toBe(true);
  });

  it("does not take an ordinary failure for it", () => {
    for (const other of [new TypeError("Failed to fetch"), new Error("Order not found"), new Error("Server Action failed"), null, undefined, "UnrecognizedActionError", 409, {}]) {
      expect(isStaleActionError(other)).toBe(false);
    }
  });
});

describe("remembering that this page is out of date", () => {
  it("starts fresh, and stays out of date once told (until the page is reloaded)", () => {
    expect(isStaleBuild()).toBe(false);
    markStaleBuild();
    expect(isStaleBuild()).toBe(true);
    markStaleBuild();
    expect(isStaleBuild()).toBe(true);
  });

  it("tells whoever is listening once, and stops telling those who left", () => {
    const heard = vi.fn();
    const left = vi.fn();
    subscribeStaleBuild(heard);
    subscribeStaleBuild(left)();
    markStaleBuild();
    markStaleBuild();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(left).not.toHaveBeenCalled();
  });

  it("noteIfStale remembers only the old-build error and says which it was", () => {
    expect(noteIfStale(new Error("boom"))).toBe(false);
    expect(isStaleBuild()).toBe(false);
    expect(noteIfStale(unrecognized())).toBe(true);
    expect(isStaleBuild()).toBe(true);
  });
});

describe("attempt: a call that fails does not take the screen with it", () => {
  it("hands back what the call returned", async () => {
    expect(await attempt(async () => ({ success: true }))).toEqual({ ok: true, value: { success: true } });
  });

  it("turns an old-build error into a result, and remembers it", async () => {
    const result = await attempt(async () => {
      throw unrecognized();
    });
    expect(result).toMatchObject({ ok: false, stale: true });
    expect(isStaleBuild()).toBe(true);
  });

  it("turns a lost connection into a result that is not the old-build case, and does not mark the page", async () => {
    const result = await attempt(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(result).toMatchObject({ ok: false, stale: false });
    expect(isStaleBuild()).toBe(false);
  });
});
