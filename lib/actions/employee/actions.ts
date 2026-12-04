// lib/actions/employee/actions.ts
"use server";

import {
  createSupabaseServerClient,
  supabaseAdmin,
} from "@/lib/supabase/server";
import { authenticate } from "@/lib/auth/session";
import { creatableStaffRoles } from "@/lib/auth/roles";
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
// Fetch all staff (waiter, kitchen, bar) for the current restaurant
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
      .in("role", ["waiter", "kitchen", "bar"])
      .order("created_at", { ascending: false });

    if (error) throw error;

    const waiters: Waiter[] = (profiles || []).map((p) => ({
      id: p.id,
      username: p.username ?? "",
      role: p.role as "waiter" | "kitchen" | "bar",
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
// Create a new staff account (waiter or kitchen; bar once BAR_ROLE_ENABLED is on)
// ---------------------------------------------------------------------------
export async function createWaiter(
  data: CreateWaiterDTO,
): Promise<WaiterResponse> {
  try {
    const { businessId, error: authError } = await getOwnerBusinessId();
    if (!businessId)
      return { success: false, error: authError ?? "Business not found" };

    // The role must be one this restaurant may create right now. The check is here and not only in
    // the form, because the form is only a picture of the rules. `bar` is off until phase 2a is the
    // rollback target (D30, lib/auth/roles.ts).
    if (!(creatableStaffRoles() as string[]).includes(data.role)) {
      return {
        success: false,
        error:
          data.role === "bar"
            ? "Bar accounts are not available yet"
            : "Choose a valid role for this account",
      };
    }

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

// ---------------------------------------------------------------------------
// Verify the owner's own password (checks credentials only, no new session)
// ---------------------------------------------------------------------------
async function verifyOwnerPassword(
  ownerEmail: string,
  ownerPassword: string,
): Promise<boolean> {
  return (await authenticate(ownerEmail, ownerPassword)) !== null;
}

// ---------------------------------------------------------------------------
// Update a staff member's username (owner must confirm their password)
// ---------------------------------------------------------------------------
export async function updateWaiterUsername(
  waiterId: string,
  newUsername: string,
  ownerPassword: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user?.email) return { success: false, error: "Not authenticated" };

    const valid = await verifyOwnerPassword(user.email, ownerPassword);
    if (!valid) return { success: false, error: "Incorrect password" };

    const { businessId, error: authError } = await getOwnerBusinessId();
    if (!businessId)
      return { success: false, error: authError ?? "Business not found" };

    // Confirm the employee belongs to this business BEFORE anything is changed. The login email below is
    // changed by id, so a foreign id (another restaurant's staff or owner, a platform account) must be
    // refused here: the business-scoped profile update at the end would match no row but could not undo it.
    const { data: employee } = await supabaseAdmin
      .from("user_profiles")
      .select("id")
      .eq("id", waiterId)
      .eq("employer_business_id", businessId)
      .maybeSingle();
    if (!employee) return { success: false, error: "Employee not found" };

    const normalized = newUsername.toLowerCase().trim();
    if (!/^[a-z0-9_]{3,30}$/.test(normalized)) {
      return {
        success: false,
        error:
          "Username must be 3–30 characters and contain only letters, numbers, or underscores",
      };
    }

    // Ensure uniqueness (excluding the current employee)
    const { data: existing } = await supabaseAdmin
      .from("user_profiles")
      .select("id")
      .eq("username", normalized)
      .neq("id", waiterId)
      .maybeSingle();

    if (existing) return { success: false, error: "Username already taken" };

    // Update the auth email (employees log in via <username>@tzs.internal)
    const { error: authUpdateError } =
      await supabaseAdmin.auth.admin.updateUserById(waiterId, {
        email: usernameToEmail(normalized),
      });
    if (authUpdateError) throw authUpdateError;

    // Update the profile row
    const { error: profileError } = await supabaseAdmin
      .from("user_profiles")
      .update({
        username: normalized,
        business_name: normalized,
        updated_at: new Date().toISOString(),
      })
      .eq("id", waiterId)
      .eq("employer_business_id", businessId);
    if (profileError) throw profileError;

    revalidatePath("/owner-dashboard/employee");
    return { success: true };
  } catch (error) {
    console.error("Error updating username:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to update username",
    };
  }
}

// ---------------------------------------------------------------------------
// Reset a staff member's password (owner must confirm their password)
// ---------------------------------------------------------------------------
export async function updateWaiterPassword(
  waiterId: string,
  newPassword: string,
  ownerPassword: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user?.email) return { success: false, error: "Not authenticated" };

    const valid = await verifyOwnerPassword(user.email, ownerPassword);
    if (!valid) return { success: false, error: "Incorrect password" };

    const { businessId, error: authError } = await getOwnerBusinessId();
    if (!businessId)
      return { success: false, error: authError ?? "Business not found" };

    // Confirm the employee belongs to this business
    const { data: profile } = await supabaseAdmin
      .from("user_profiles")
      .select("id")
      .eq("id", waiterId)
      .eq("employer_business_id", businessId)
      .maybeSingle();
    if (!profile) return { success: false, error: "Employee not found" };

    if (newPassword.length < 6)
      return {
        success: false,
        error: "Password must be at least 6 characters",
      };

    const { error: updateError } =
      await supabaseAdmin.auth.admin.updateUserById(waiterId, {
        password: newPassword,
      });
    if (updateError) throw updateError;

    return { success: true };
  } catch (error) {
    console.error("Error resetting password:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to reset password",
    };
  }
}
