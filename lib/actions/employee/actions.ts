// lib/actions/employee/actions.ts
"use server";

import {
  createSupabaseServerClient,
  supabaseAdmin,
} from "@/lib/supabase/server";
import { CreateWaiterDTO, Waiter, WaiterResponse } from "@/lib/types/employee";
import { revalidatePath } from "next/cache";

/** Convert a staff username to its internal Supabase auth email. */
function usernameToEmail(username: string): string {
  return `${username.toLowerCase()}@tzs.internal`;
}

// ---------------------------------------------------------------------------
// Helper to get the current owner's business id
// ---------------------------------------------------------------------------
async function getOwnerBusinessId(): Promise<{
  businessId: string | null;
  error?: string;
}> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { businessId: null, error: "Not authenticated" };

  const { data: profile } = await supabase
    .from("user_profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  if (profile?.role !== "restaurant-owner") {
    return {
      businessId: null,
      error: "Only restaurant owners can manage employees",
    };
  }

  const { data: businessInfo } = await supabase
    .from("business_information")
    .select("id")
    .eq("user_id", user.id)
    .single();

  return { businessId: businessInfo?.id || null };
}

// ---------------------------------------------------------------------------
// Fetch all staff (waiter + kitchen) for the current restaurant
// ---------------------------------------------------------------------------
export async function getWaiters(): Promise<WaiterResponse> {
  try {
    const { businessId, error: authError } = await getOwnerBusinessId();
    if (!businessId)
      return { success: false, error: authError ?? "Business not found" };

    const { data: profiles, error } = await supabaseAdmin
      .from("user_profiles")
      .select(
        "id, username, role, status, employer_business_id, first_login, created_at, updated_at",
      )
      .eq("employer_business_id", businessId)
      .in("role", ["waiter", "kitchen"])
      .order("created_at", { ascending: false });

    if (error) throw error;

    const waiters: Waiter[] = (profiles || []).map((p) => ({
      id: p.id,
      username: p.username ?? "",
      role: p.role as "waiter" | "kitchen",
      status: p.status as "pending" | "approved" | "rejected",
      employer_business_id: p.employer_business_id,
      first_login: p.first_login,
      created_at: p.created_at,
      updated_at: p.updated_at,
    }));

    return { success: true, waiters };
  } catch (error) {
    console.error("Error fetching staff:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to fetch employees",
    };
  }
}

// ---------------------------------------------------------------------------
// Create a new staff account (waiter or kitchen)
// ---------------------------------------------------------------------------
export async function createWaiter(
  data: CreateWaiterDTO,
): Promise<WaiterResponse> {
  try {
    const { businessId, error: authError } = await getOwnerBusinessId();
    if (!businessId)
      return { success: false, error: authError ?? "Business not found" };

    const normalizedUsername = data.username.toLowerCase().trim();

    // Validate username format (letters, numbers, underscores only)
    if (!/^[a-z0-9_]{3,30}$/.test(normalizedUsername)) {
      return {
        success: false,
        error:
          "Username must be 3–30 characters and contain only letters, numbers, or underscores",
      };
    }

    // Check username is globally unique
    const { data: existing } = await supabaseAdmin
      .from("user_profiles")
      .select("id")
      .eq("username", normalizedUsername)
      .maybeSingle();

    if (existing) {
      return {
        success: false,
        error: "This username is already taken. Please choose another.",
      };
    }

    const internalEmail = usernameToEmail(normalizedUsername);

    // Create auth user via admin API (no real email needed — using internal address)
    const { data: authData, error: createError } =
      await supabaseAdmin.auth.admin.createUser({
        email: internalEmail,
        password: data.password,
        email_confirm: true,
      });

    if (createError) throw createError;

    const userId = authData.user.id;

    // Insert user_profiles row
    const { error: profileError } = await supabaseAdmin
      .from("user_profiles")
      .insert({
        id: userId,
        business_name: normalizedUsername, // required NOT NULL field — reuse username
        phone_number: "", // not collected for staff
        username: normalizedUsername,
        role: data.role,
        status: "approved",
        first_login: false,
        employer_business_id: businessId,
      });

    if (profileError) {
      // Rollback: delete the auth user
      await supabaseAdmin.auth.admin.deleteUser(userId);
      throw profileError;
    }

    revalidatePath("/owner-dashboard/employee");

    const waiter: Waiter = {
      id: userId,
      username: normalizedUsername,
      role: data.role,
      status: "approved",
      employer_business_id: businessId,
      first_login: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    return { success: true, waiter };
  } catch (error) {
    console.error("Error creating staff account:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to create employee",
    };
  }
}

// ---------------------------------------------------------------------------
// Delete a staff member
// ---------------------------------------------------------------------------
export async function deleteWaiter(
  waiterId: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const { businessId, error: authError } = await getOwnerBusinessId();
    if (!businessId)
      return { success: false, error: authError ?? "Business not found" };

    const supabase = await createSupabaseServerClient();
    const { data: profile, error: fetchError } = await supabase
      .from("user_profiles")
      .select("id, employer_business_id")
      .eq("id", waiterId)
      .eq("employer_business_id", businessId)
      .single();

    if (fetchError || !profile) {
      return { success: false, error: "Employee not found" };
    }

    const { error: deleteError } =
      await supabaseAdmin.auth.admin.deleteUser(waiterId);
    if (deleteError) throw deleteError;

    revalidatePath("/owner-dashboard/employee");
    return { success: true };
  } catch (error) {
    console.error("Error deleting staff account:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to delete employee",
    };
  }
}
