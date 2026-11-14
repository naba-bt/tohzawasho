// lib/auth/first-login.ts
// Gate for the two API routes that finish an owner's first-login setup.
// /api/* skips the proxy, so these routes must check who is calling themselves.
import {
  createSupabaseServerClient,
  supabaseAdmin,
} from "@/lib/supabase/server";

export type FirstLoginOwnerCheck =
  | { ok: true; userId: string }
  | { ok: false; status: 401 | 403; error: string };

/**
 * Returns the signed-in user only if they are an approved restaurant owner who has
 * not finished first-login setup yet. The user id always comes from the session
 * cookie, never from anything the caller sends.
 */
export async function requireFirstLoginOwner(): Promise<FirstLoginOwnerCheck> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  const { data: profile } = await supabaseAdmin
    .from("user_profiles")
    .select("role, status, first_login")
    .eq("id", user.id)
    .maybeSingle();

  if (
    !profile ||
    profile.role !== "restaurant-owner" ||
    profile.status !== "approved" ||
    !profile.first_login
  ) {
    return { ok: false, status: 403, error: "Access denied" };
  }

  return { ok: true, userId: user.id };
}
