// Who may press Send at a table (audit F13, issue #119). One rule, used by the server when it refuses a send
// (lib/sessions/rounds.ts) and by the member view that tells each phone whether to show the button, so the two can
// never disagree.
//   draft            the table is not open yet: anyone at the table may send the first order (plan next-party 3.9, D20),
//                    so a table is never stuck when the person who started it has left. The owner still Accepts it.
//   awaiting_staff   the first order is with the owner: nobody sends again until the owner answers. The list stays open, so
//                    dishes can be added meanwhile and are sent after the answer.
//   open             later rounds: anyone, or only the captain, as the restaurant chose (who_can_send).
//   settling         the group has finished ordering and is paying (PR 5 of the next-party plan): nobody sends.

export type WhoCanSend = "anyone" | "captain";
export type SessionStatus = "draft" | "awaiting_staff" | "open" | "settling";

export function canSend(input: { status: SessionStatus; isCaptain: boolean; whoCanSend: WhoCanSend }): boolean {
  if (input.status === "awaiting_staff" || input.status === "settling") return false;
  if (input.status === "open") return input.isCaptain || input.whoCanSend === "anyone";
  return true;
}
