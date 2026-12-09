import { describe, expect, it } from "vitest";
import { alreadyAsked, askForPlace, placeNow } from "@/components/customer-menu/seatFlow";
import type { ApiResult } from "@/components/customer-menu/tableSessionApi";

const ok: ApiResult = { ok: true, status: 200 };

function api(...answers: ApiResult[]) {
  const calls: Array<[string, string, unknown]> = [];
  const post = async (path: string, method: "POST", body: unknown) => {
    calls.push([path, method, body]);
    return answers[calls.length - 1] ?? ok;
  };
  return { calls, post };
}

describe("asking for a place at the table (retest RT01)", () => {
  it.each(["draft", "join"] as const)("gets the phone's identity before it sends the %s", async (kind) => {
    const { calls, post } = api();
    expect(await askForPlace(post, "abc/123", kind, "Dorji")).toEqual(ok);
    expect(calls).toEqual([
      ["/api/t/abc%2F123/identity", "POST", {}],
      [`/api/t/abc%2F123/${kind}`, "POST", { nickname: "Dorji" }],
    ]);
  });

  it.each([
    { ok: false, status: 0, reason: "unavailable" },
    { ok: false, status: 0, reason: "timeout" },
    { ok: false, status: 503, reason: "unavailable" },
  ] satisfies ApiResult[])("sends nothing more when the identity step fails ($status $reason)", async (failure) => {
    const { calls, post } = api(failure);
    expect(await askForPlace(post, "abc", "join", "Dorji")).toEqual(failure);
    expect(calls).toHaveLength(1);
  });

  it("knows the answers that mean an earlier try went through", () => {
    expect(["already_member", "already_waiting", "session_exists", "blocked", undefined].map(alreadyAsked)).toEqual([true, true, false, false, false]);
  });

  it("reads where that left the phone from a fresh look at the table", () => {
    expect(placeNow({ state: "member", tableId: "t1" }, "t1")).toBe("seated");
    expect(placeNow({ state: "member", tableId: "t2" }, "t1")).toBeNull();
    expect(placeNow({ state: "visitor", waiting: true }, "t1")).toBe("waiting");
    expect(placeNow({ state: "visitor", waiting: false }, "t1")).toBeNull();
    expect(placeNow({ state: "none" }, "t1")).toBeNull();
    expect(placeNow(undefined, "t1")).toBeNull();
  });
});

describe("starting a group beside the one that has finished eating (plan next-party 3.2)", () => {
  it("sends newGroup only with the start, and only when the guest answered Yes", async () => {
    const yes = api();
    await askForPlace(yes.post, "abc", "draft", "Karma", true);
    expect(yes.calls[1]).toEqual(["/api/t/abc/draft", "POST", { nickname: "Karma", newGroup: true }]);

    const plain = api();
    await askForPlace(plain.post, "abc", "draft", "Karma");
    expect(plain.calls[1]).toEqual(["/api/t/abc/draft", "POST", { nickname: "Karma" }]);

    // asking to join never carries it
    const join = api();
    await askForPlace(join.post, "abc", "join", "Karma", true);
    expect(join.calls[1]).toEqual(["/api/t/abc/join", "POST", { nickname: "Karma" }]);
  });
});

describe("saying 'I'm new here' to a draft that was left behind", () => {
  it("sends newHere only with a join, and only when the guest chose it", async () => {
    const here = api();
    await askForPlace(here.post, "abc", "join", "Tashi", false, true);
    expect(here.calls[1]).toEqual(["/api/t/abc/join", "POST", { nickname: "Tashi", newHere: true }]);

    const plain = api();
    await askForPlace(plain.post, "abc", "join", "Tashi");
    expect(plain.calls[1]).toEqual(["/api/t/abc/join", "POST", { nickname: "Tashi" }]);

    // starting a table never carries it, and the "new group" answer is not mixed up with it
    const start = api();
    await askForPlace(start.post, "abc", "draft", "Tashi", false, true);
    expect(start.calls[1]).toEqual(["/api/t/abc/draft", "POST", { nickname: "Tashi" }]);
  });
});
