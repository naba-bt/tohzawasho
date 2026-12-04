// lib/auth/landing.ts
// Where a user lands after signing in. One function, used by every way of signing in (password and Google),
// so a new role or sign-in method cannot send someone to the wrong place.

export interface LandingProfile {
  role: string;
  first_login: boolean;
}

export function landingPath(profile: LandingProfile): string {
  if (profile.first_login) return "/information-setup";
  if (profile.role === "super-admin") return "/super-admin-dashboard/dashboard";
  if (profile.role === "restaurant-owner") return "/owner-dashboard"; // Orders while open, else the Dashboard
  return "/owner-dashboard/order"; // waiter, kitchen, bar
}

/** The page where a user manages their own account, which is where Google is linked. */
export function accountPath(role: string): string {
  return role === "super-admin" ? "/super-admin-dashboard/account" : "/owner-dashboard/profile";
}
