// Create a new file: lib/actions/user/actions.ts
"use server";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { cache } from "react";

export interface SidebarData {
  success: boolean;
  data?: {
    businessName: string;
    businessType: string;
    logoUrl?: string;
    email: string;
    initials: string;
    role: string;
    username?: string; // set for staff accounts
  };
  error?: string;
}

export const getSidebarData = cache(async (): Promise<SidebarData> => {
  try {
    const supabase = await createSupabaseServerClient();

    // Get current user
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      return { success: false, error: "User not authenticated" };
    }

    // Generate initials helper
    const generateInitials = (name: string): string => {
      const words = name.trim().split(" ");
      if (words.length === 1) return words[0].substring(0, 2).toUpperCase();
      return words
        .slice(0, 2)
        .map((w) => w.charAt(0))
        .join("")
        .toUpperCase();
    };

    // The profile and the owner's business row do not depend on each other, so
    // fetch them together (staff accounts simply find no business of their own).
    const [
      { data: profile, error: profileError },
      { data: businessInfo, error: businessError },
    ] = await Promise.all([
      supabase
        .from("user_profiles")
        .select("business_name, role, username, employer_business_id")
        .eq("id", user.id)
        .single(),
      supabase
        .from("business_information")
        .select("business_type, logo_url")
        .eq("user_id", user.id)
        .maybeSingle(),
    ]);

    if (profileError || !profile) {
      return { success: false, error: "Failed to fetch user profile" };
    }

    const isStaff =
      profile.role === "waiter" ||
      profile.role === "kitchen" ||
      profile.role === "bar";

    // ── Staff and restaurant admins: the business is their employer's ─────────
    if (isStaff || profile.role === "restaurant-admin") {
      if (!profile.employer_business_id) {
        return { success: false, error: "No employer linked to this account" };
      }

      // Get employer's business_information row
      const { data: employerBiz, error: bizError } = await supabase
        .from("business_information")
        .select("business_type, logo_url, user_id")
        .eq("id", profile.employer_business_id)
        .single();

      if (bizError || !employerBiz) {
        return { success: false, error: "Failed to fetch employer business" };
      }

      // Get employer's business name from their user_profiles row
      const { data: employerProfile, error: ownerError } = await supabase
        .from("user_profiles")
        .select("business_name")
        .eq("id", employerBiz.user_id)
        .single();

      if (ownerError || !employerProfile) {
        return { success: false, error: "Failed to fetch employer name" };
      }

      return {
        success: true,
        data: {
          businessName: employerProfile.business_name,
          businessType: employerBiz.business_type,
          logoUrl: employerBiz.logo_url ?? undefined,
          email: isStaff ? "" : user.email || "",
          initials: generateInitials(employerProfile.business_name),
          role: profile.role,
          username: profile.username ?? undefined,
        },
      };
    }

    // ── Owner path ───────────────────────────────────────────────────────────
    if (businessError || !businessInfo) {
      return { success: false, error: "Failed to fetch business information" };
    }

    return {
      success: true,
      data: {
        businessName: profile.business_name,
        businessType: businessInfo.business_type,
        logoUrl: businessInfo.logo_url ?? undefined,
        email: user.email || "",
        initials: generateInitials(profile.business_name),
        role: profile.role,
      },
    };
  } catch (error) {
    console.error("Error fetching sidebar data:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
});
