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

/** business_id for the current user: owner first, then staff's employer. */
export const getCurrentUserBusinessId = cache(
  async (): Promise<string | null> => {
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
    if (businessInfo?.id) return businessInfo.id;

    const { data: profile } = await supabase
      .from("user_profiles")
      .select("employer_business_id")
      .eq("id", user.id)
      .maybeSingle();
    return profile?.employer_business_id || null;
  },
);
