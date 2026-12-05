// app/api/profile/route.ts
import { uploadBusinessImage } from "@/lib/business/setup";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { auditContextForCurrentUser } from "@/lib/audit/context";
import { saveProfile } from "@/lib/business/profile-update";
import { changeOwnPassword } from "@/lib/auth/own-password";
import {
  changePasswordSchema,
  updateProfileSchema,
} from "@/lib/validations/profile/update";
import { NextRequest, NextResponse } from "next/server";

// Helper function to get business_id for the current user
async function getCurrentUserBusinessId(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  userId: string
): Promise<string | null> {
  const { data: businessInfo } = await supabase
    .from("business_information")
    .select("id")
    .eq("user_id", userId)
    .single();

  return businessInfo?.id || null;
}

// GET - Fetch current profile data
export async function GET() {
  try {
    const supabase = await createSupabaseServerClient();

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json(
        { success: false, error: "Not authenticated" },
        { status: 401 }
      );
    }

    // Get user profile data
    const { data: userProfile, error: userError } = await supabase
      .from("user_profiles")
      .select("phone_number")
      .eq("id", user.id)
      .single();

    if (userError) {
      return NextResponse.json(
        { success: false, error: "Failed to fetch user profile" },
        { status: 500 }
      );
    }

    // Get business information
    const { data: businessInfo, error: businessError } = await supabase
      .from("business_information")
      .select("*")
      .eq("user_id", user.id)
      .single();

    if (businessError) {
      return NextResponse.json(
        { success: false, error: "Failed to fetch business information" },
        { status: 500 }
      );
    }

    // Get business hours
    const { data: businessHours, error: hoursError } = await supabase
      .from("business_hours")
      .select("*")
      .eq("business_id", businessInfo.id)
      .order("day_of_week");

    if (hoursError) {
      return NextResponse.json(
        { success: false, error: "Failed to fetch business hours" },
        { status: 500 }
      );
    }

    const profileData = {
      email: user.email || "",
      phone_number: userProfile.phone_number || "",
      business_type: businessInfo.business_type || "",
      location: businessInfo.location || "",
      description: businessInfo.description || "",
      logo_url: businessInfo.logo_url,
      cover_photo_url: businessInfo.cover_photo_url,
      business_hours: businessHours || [],
    };

    return NextResponse.json({ success: true, data: profileData });
  } catch (error) {
    console.error("Profile fetch error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch profile data" },
      { status: 500 }
    );
  }
}

// PUT - Update profile data
export async function PUT(request: NextRequest) {
  try {
    const supabase = await createSupabaseServerClient();

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json(
        { success: false, error: "Not authenticated" },
        { status: 401 }
      );
    }

    const formData = await request.formData();

    // Extract form data
    const email = formData.get("email") as string;
    const phoneNumber = formData.get("phoneNumber") as string;
    const businessType = formData.get("businessType") as string;
    const location = formData.get("location") as string;
    const description = formData.get("description") as string;
    const openingDays = formData.getAll("openingDays") as string[];
    const openingTime = formData.get("openingTime") as string;
    const closingTime = formData.get("closingTime") as string;
    const logo = formData.get("logo") as File;
    const coverPhoto = formData.get("coverPhoto") as File;

    // Create validation data
    const validationData = {
      email: email || undefined,
      phoneNumber: phoneNumber || undefined,
      businessType: businessType || undefined,
      location: location || undefined,
      description: description || undefined,
      openingDays: openingDays.length > 0 ? openingDays : undefined,
      openingTime: openingTime || undefined,
      closingTime: closingTime || undefined,
    };

    // Validate the data
    const validationResult = updateProfileSchema.safeParse(validationData);

    if (!validationResult.success) {
      const { fieldErrors } = validationResult.error.flatten();
      return NextResponse.json(
        { success: false, errors: fieldErrors },
        { status: 400 }
      );
    }

    const businessId = await getCurrentUserBusinessId(supabase, user.id);
    if (!businessId) {
      return NextResponse.json(
        { success: false, error: "Business not found" },
        { status: 404 }
      );
    }

    // Upload images if provided
    let logoUrl: string | undefined;
    let coverPhotoUrl: string | undefined;

    if (logo && logo.size > 0) {
      const logoUploadResult = await uploadBusinessImage(
        user.id,
        logo,
        "logos"
      );
      if (logoUploadResult.success) {
        logoUrl = logoUploadResult.url;
      } else {
        return NextResponse.json(
          { success: false, error: "Failed to upload logo" },
          { status: 500 }
        );
      }
    }

    if (coverPhoto && coverPhoto.size > 0) {
      const coverUploadResult = await uploadBusinessImage(
        user.id,
        coverPhoto,
        "covers"
      );
      if (coverUploadResult.success) {
        coverPhotoUrl = coverUploadResult.url;
      } else {
        return NextResponse.json(
          { success: false, error: "Failed to upload cover photo" },
          { status: 500 }
        );
      }
    }

    // Everything below is ONE transaction with its audit record (lib/business/profile-update.ts).
    const audit = await auditContextForCurrentUser();
    if (!audit) {
      return NextResponse.json({ success: false, error: "Not authenticated" }, { status: 401 });
    }
    const saved = await saveProfile({
      userId: user.id,
      businessId,
      audit,
      change: {
        email: email && email !== user.email ? email : undefined,
        phoneNumber: phoneNumber || undefined,
        businessType: businessType || undefined,
        location: location || undefined,
        description: description ?? undefined,
        logoUrl,
        coverPhotoUrl,
        hours: openingDays && openingDays.length > 0 && openingTime && closingTime ? { days: openingDays, opening: openingTime, closing: closingTime } : undefined,
      },
    });
    if (!saved.ok) {
      if (saved.code === "email_in_use") {
        console.warn(`Profile email change rejected, address already in use (user ${user.id})`);
        return NextResponse.json({ success: false, error: "This email is already used by another account" }, { status: 409 });
      }
      return NextResponse.json({ success: false, error: "Business not found" }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Profile update error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to update profile" },
      { status: 500 }
    );
  }
}

// POST - Change password
export async function POST(request: NextRequest) {
  try {
    const supabase = await createSupabaseServerClient();

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json(
        { success: false, error: "Not authenticated" },
        { status: 401 }
      );
    }

    const body = await request.json();
    const { currentPassword, newPassword, confirmPassword } = body;

    // Validate the data
    const validationResult = changePasswordSchema.safeParse({
      currentPassword,
      newPassword,
      confirmPassword,
    });

    if (!validationResult.success) {
      const { fieldErrors } = validationResult.error.flatten();
      return NextResponse.json(
        { success: false, errors: fieldErrors },
        { status: 400 }
      );
    }

    // Verify current password by attempting to sign in
    const { error: verifyError } = await supabase.auth.signInWithPassword({
      email: user.email!,
      password: currentPassword,
    });

    if (verifyError) {
      return NextResponse.json(
        { success: false, error: "Current password is incorrect" },
        { status: 401 }
      );
    }

    // The new password and its record are one transaction (lib/auth/own-password.ts).
    const audit = await auditContextForCurrentUser();
    if (!audit) {
      return NextResponse.json({ success: false, error: "Not authenticated" }, { status: 401 });
    }
    const changed = await changeOwnPassword({ userId: user.id, newPassword, audit });
    if (!changed.ok) {
      return NextResponse.json(
        { success: false, error: "Failed to update password" },
        { status: 500 }
      );
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Password change error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to change password" },
      { status: 500 }
    );
  }
}
