// lib/auth/helpers.ts
import { mayUsePassword, PASSWORD_OFF_MESSAGE } from "@/lib/auth/password-policy";
import { supabaseAdmin } from "@/lib/supabase/server";
import { createDbClient } from "@/lib/db/pgrest";

export type UserRole = "super-admin" | "restaurant-owner";
export type UserStatus = "pending" | "approved" | "rejected";

export interface SignupData {
  businessName: string;
  email: string;
  phoneNumber: string;
  password: string;
  businessLicenseUrl?: string;
}

export interface UserProfile {
  id: string;
  business_name: string;
  phone_number: string;
  business_license_url?: string;
  role: UserRole;
  status: UserStatus;
  first_login: boolean;
  created_at: string;
  updated_at: string;
}

const supabase = createDbClient();

// Sign up a new restaurant owner
export async function signupRestaurantOwner(data: SignupData) {
  // Once owners have moved to Google, nobody makes a new owner with a password (plan phase 4).
  if (!mayUsePassword("restaurant-owner")) return { success: false, error: PASSWORD_OFF_MESSAGE };
  try {
    // Create auth user
    const { data: authData, error: authError } =
      await supabaseAdmin.auth.admin.createUser({
        email: data.email,
        password: data.password,
        email_confirm: true, // Auto-confirm email for now
      });

    if (authError) throw authError;
    if (!authData.user) throw new Error("Failed to create user");

    // Create profile
    const { error: profileError } = await supabaseAdmin
      .from("user_profiles")
      .insert({
        id: authData.user.id,
        business_name: data.businessName,
        phone_number: data.phoneNumber,
        business_license_url: data.businessLicenseUrl,
        role: "restaurant-owner",
        status: "pending",
      });

    if (profileError) throw profileError;

    // Create signup request for admin review
    const { error: requestError } = await supabaseAdmin
      .from("signup_requests")
      .insert({
        user_id: authData.user.id,
        business_name: data.businessName,
        email: data.email,
        phone_number: data.phoneNumber,
        business_license_url: data.businessLicenseUrl,
        status: "pending",
      });

    if (requestError) throw requestError;

    return { success: true, user: authData.user };
  } catch (error) {
    console.error("Signup error:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "An unexpected error occurred",
    };
  }
}

// Login user - Note: This is typically handled by the login API route
export async function loginUser(emailOrPhone: string, password: string) {
  try {
    // Try to login with email first
    let { data, error } = await supabase.auth.signInWithPassword({
      email: emailOrPhone,
      password: password,
    });

    // If email login fails and input looks like phone, try to find user by phone
    if (error && !emailOrPhone.includes("@")) {
      const { data: profiles } = await supabase
        .from("user_profiles")
        .select("id")
        .eq("phone_number", emailOrPhone)
        .single();

      if (profiles) {
        // Get user email from auth.users
        const { data: userData } = await supabaseAdmin.auth.admin.getUserById(
          profiles.id
        );
        if (userData.user) {
          const { data: loginData, error: loginError } =
            await supabase.auth.signInWithPassword({
              email: userData.user.email!,
              password: password,
            });
          data = loginData;
          error = loginError;
        }
      }
    }

    if (error) throw error;
    if (!data.user) throw new Error("Login failed");

    // Get user profile
    const { data: profile, error: profileError } = await supabase
      .from("user_profiles")
      .select("*")
      .eq("id", data.user.id)
      .single();

    if (profileError) throw profileError;

    // Check if user is approved with specific error messages
    if (profile.status !== "approved") {
      await supabase.auth.signOut();

      let errorMessage: string;
      switch (profile.status) {
        case "pending":
          errorMessage =
            "Your account is pending approval. Please wait for admin approval.";
          break;
        case "rejected":
          if (profile.role === "restaurant-owner") {
            errorMessage =
              "Your restaurant account has been suspended. Please contact support for assistance.";
          } else {
            errorMessage =
              "Your account application has been rejected. Please contact support for more information.";
          }
          break;
        default:
          errorMessage =
            "Your account status is invalid. Please contact support.";
          break;
      }

      throw new Error(errorMessage);
    }

    return {
      success: true,
      user: data.user,
      profile,
      isFirstLogin: profile.first_login,
    };
  } catch (error) {
    console.error("Login error:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "An unexpected error occurred",
    };
  }
}

// Mark first login as complete - Used by server-side API routes
export async function completeFirstLogin(userId: string) {
  try {
    const { error } = await supabaseAdmin
      .from("user_profiles")
      .update({ first_login: false })
      .eq("id", userId);

    if (error) throw error;
    return { success: true };
  } catch (error) {
    console.error("Complete first login error:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "An unexpected error occurred",
    };
  }
}

// Get pending signup requests (for super admin)
export async function getPendingSignupRequests() {
  try {
    const { data, error } = await supabaseAdmin
      .from("signup_requests")
      .select("*")
      .eq("status", "pending")
      .order("created_at", { ascending: false });

    if (error) throw error;
    return { success: true, data };
  } catch (error) {
    console.error("Get pending requests error:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "An unexpected error occurred",
    };
  }
}

// Approve/reject signup request
export async function updateSignupRequestStatus(
  requestId: string,
  status: "approved" | "rejected",
  adminId: string
) {
  try {
    // Update signup request using service role
    const { data: request, error: requestError } = await supabaseAdmin
      .from("signup_requests")
      .update({
        status,
        reviewed_at: new Date().toISOString(),
        reviewed_by: adminId,
      })
      .eq("id", requestId)
      .select("user_id")
      .single();

    if (requestError) throw requestError;

    // Update user profile status using service role
    const { error: profileError } = await supabaseAdmin
      .from("user_profiles")
      .update({ status })
      .eq("id", request.user_id);

    if (profileError) throw profileError;

    // A rejected account must not stay signed in on a cookie issued earlier.
    if (status === "rejected") {
      const { error: sessionError } = await supabaseAdmin
        .from("sessions")
        .delete()
        .eq("user_id", request.user_id);
      if (sessionError) throw sessionError;
    }

    return { success: true };
  } catch (error) {
    console.error("Update signup status error:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "An unexpected error occurred",
    };
  }
}

// Get current user profile - Note: This should typically be used client-side
// For server-side usage, consider using the server client
export async function getCurrentUserProfile() {
  try {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { success: false, error: "Not authenticated" };

    const { data: profile, error } = await supabase
      .from("user_profiles")
      .select("*")
      .eq("id", user.id)
      .single();

    if (error) throw error;
    return { success: true, data: profile };
  } catch (error) {
    console.error("Get user profile error:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "An unexpected error occurred",
    };
  }
}
