import { describe, expect, it } from "vitest";
import { canSend, type SessionStatus, type WhoCanSend } from "@/lib/sessions/send-rules";

// Who may press Send (audit F13, issue #119): one rule for the server's refusal and for the button on each phone.

describe("who may send", () => {
  const cases: Array<[SessionStatus, WhoCanSend, boolean, boolean]> = [
    // status, who_can_send, isCaptain, may send
    ["draft", "anyone", true, true],
    ["draft", "anyone", false, false], // the first order is the captain's, whatever the setting
    ["draft", "captain", true, true],
    ["draft", "captain", false, false],
    ["awaiting_staff", "anyone", true, false], // with the owner: nobody
    ["awaiting_staff", "anyone", false, false],
    ["awaiting_staff", "captain", true, false],
    ["open", "anyone", true, true],
    ["open", "anyone", false, true],
    ["open", "captain", true, true],
    ["open", "captain", false, false],
  ];
  it.each(cases)("%s, who_can_send=%s, captain=%s -> %s", (status, whoCanSend, isCaptain, expected) => {
    expect(canSend({ status, whoCanSend, isCaptain })).toBe(expected);
  });
});
