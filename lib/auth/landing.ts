// lib/auth/landing.ts
// Where a user lands after signing in. One function, used by every way of signing in (password and Google),
// so a new role or sign-in method cannot send someone to the wrong place.
import { homeFor, PLATFORM_ROLES, STAFF_HOME } from "@/lib/auth/routing";

export interface LandingProfile {
  role: string;
  first_login: boolean;
}

export function landingPath(profile: LandingProfile): string {
  if (profile.first_login) return "/information-setup";
  return homeFor(profile.role) ?? STAFF_HOME; // as before: an unrecognised role gets the order page, which refuses it
}

/** The page where a user manages their own account, which is where Google is linked. */
export function accountPath(role: string): string {
  return (PLATFORM_ROLES as readonly string[]).includes(role) ? "/super-admin-dashboard/account" : "/owner-dashboard/profile";
}
