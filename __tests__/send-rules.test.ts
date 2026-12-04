import { describe, expect, it } from "vitest";
import { canSend, type SessionStatus, type WhoCanSend } from "@/lib/sessions/send-rules";

// Who may press Send (audit F13, issue #119): one rule for the server's refusal and for the button on each phone.

describe("who may send", () => {
  const cases: Array<[SessionStatus, WhoCanSend, boolean, boolean]> = [
    // status, who_can_send, isCaptain, may send
    ["draft", "anyone", true, true],
    ["draft", "anyone", false, true], // anyone at the table sends the first order (plan next-party 3.9, D20)
    ["draft", "captain", true, true],
    ["draft", "captain", false, true], // whatever the setting: it is about later orders, and the owner still Accepts
    ["awaiting_staff", "anyone", true, false], // with the owner: nobody
    ["awaiting_staff", "anyone", false, false],
    ["awaiting_staff", "captain", true, false],
    ["open", "anyone", true, true],
    ["open", "anyone", false, true],
    ["open", "captain", true, true],
    ["open", "captain", false, false],
    ["settling", "anyone", true, false], // paying (PR 5 of the next-party plan): nobody, the captain neither
    ["settling", "anyone", false, false],
  ];
  it.each(cases)("%s, who_can_send=%s, captain=%s -> %s", (status, whoCanSend, isCaptain, expected) => {
    expect(canSend({ status, whoCanSend, isCaptain })).toBe(expected);
  });
});
