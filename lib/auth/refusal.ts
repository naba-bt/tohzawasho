// lib/auth/refusal.ts
// Where to send a person a page has turned away. The "no access" notice (lib/auth/routing.ts) goes only with a real refusal:
// the permission check said no. A page that could not load, or whose check threw (the database did not answer), sends the
// person home quietly: telling them they have no access would be wrong.
import { FORBIDDEN_MESSAGE } from "@/lib/auth/roles";
import { withNoAccessNotice } from "@/lib/auth/routing";

export function homeAfterRefusal(home: string, error: string | undefined): string {
  return error === FORBIDDEN_MESSAGE ? withNoAccessNotice(home) : home;
}
