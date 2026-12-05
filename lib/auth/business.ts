// lib/auth/business.ts
// Shared, per-request memoised business lookups. React's cache() dedupes calls
// made within a single server render/action, so several actions resolving the
// same user cost one auth call and one business query instead of one each.
import { cache } from "react";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/** business_id owned by the current user (owners only). */
export const getOwnedBusinessId = cache(async (): Promise<string | null> => {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const { data: businessInfo } = await supabase
    .from("business_information")
    .select("id")
    .eq("user_id", user.id)
    .maybeSingle();

  return businessInfo?.id || null;
});

export interface UserContext {
  userId: string;
  /** Role from user_profiles, or null when the profile could not be read. */
  role: string | null;
  /** The business this user owns, or their employer's business for staff. */
  businessId: string | null;
  /**
   * A name for the person as they should appear in a record: their username, else their sign-in email. Staff emails are
   * internal (`name@tzs.internal`), so the username matters. Optional so existing callers and mocks are unaffected.
   */
  label?: string | null;
}

/**
 * The signed-in user, their role and their business, resolved once per request.
 * The business and profile lookups only need the user id, so they run together
 * (staff used to wait for the business lookup to miss before the profile query).
 */
export const getCurrentUserContext = cache(
  async (): Promise<UserContext | null> => {
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return null;

    const [{ data: businessInfo }, { data: profile }] = await Promise.all([
      supabase
        .from("business_information")
        .select("id")
        .eq("user_id", user.id)
        .maybeSingle(),
      supabase
        .from("user_profiles")
        .select("role, employer_business_id, username")
        .eq("id", user.id)
        .maybeSingle(),
    ]);

    return {
      userId: user.id,
      role: profile?.role ?? null,
      businessId: businessInfo?.id ?? profile?.employer_business_id ?? null,
      label: profile?.username ?? user.email ?? null,
    };
  },
);

/** business_id for the current user: owner first, then staff's employer. */
export const getCurrentUserBusinessId = cache(
  async (): Promise<string | null> => {
    return (await getCurrentUserContext())?.businessId ?? null;
  },
);
