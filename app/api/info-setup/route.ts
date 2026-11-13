// app/api/info-setup/route.ts
import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { requireFirstLoginOwner } from "@/lib/auth/first-login";

// Configuration
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

// Day mapping for constraint compliance
const dayMapping: Record<string, string> = {
  Mon: "monday",
  Tue: "tuesday",
  Wed: "wednesday",
  Thu: "thursday",
  Fri: "friday",
  Sat: "saturday",
  Sun: "sunday",
};

// Create supabase client
const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

export async function POST(request: NextRequest) {
  try {
    // Who is calling comes from the session, never from the form: this route writes
    // with the service-role key, and /api/* skips the proxy.
    const auth = await requireFirstLoginOwner();
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.error },
        { status: auth.status }
      );
    }
    const userId = auth.userId;

    // Parse form data
    const formData = await request.formData();

    // Get business information
    const businessType = formData.get("businessType") as string;
    const location = formData.get("location") as string;
    const openingDays = formData.getAll("openingDays") as string[];
    const openingTime = formData.get("openingTime") as string;
    const closingTime = formData.get("closingTime") as string;
    const description = formData.get("description") as string;
    const logo = formData.get("logo") as File;
    const coverPhoto = formData.get("coverPhoto") as File;

    // Validate required fields
    if (
      !businessType ||
      !location ||
      openingDays.length === 0 ||
      !openingTime ||
      !closingTime
    ) {
      return NextResponse.json(
        { success: false, error: "Missing required fields" },
        { status: 400 }
      );
    }

    // Upload images to Supabase Storage if provided
    let logoUrl: string | undefined;
    let coverPhotoUrl: string | undefined;

    if (logo && logo.size > 0) {
      try {
        // Validate logo file
        const validationError = validateImageFile(logo, "logo");
        if (validationError) {
          return NextResponse.json(
            { success: false, error: validationError },
            { status: 400 }
          );
        }
        logoUrl = await uploadImageToSupabase(logo, "logos", userId);
      } catch (error) {
        console.error("Logo upload error:", error);
        return NextResponse.json(
          { success: false, error: "Failed to upload logo" },
          { status: 500 }
        );
      }
    }

    if (coverPhoto && coverPhoto.size > 0) {
      try {
        // Validate cover photo
        const validationError = validateImageFile(coverPhoto, "cover photo");
        if (validationError) {
          return NextResponse.json(
            { success: false, error: validationError },
            { status: 400 }
          );
        }
        coverPhotoUrl = await uploadImageToSupabase(
          coverPhoto,
          "covers",
          userId
        );
      } catch (error) {
        console.error("Cover photo upload error:", error);
        return NextResponse.json(
          { success: false, error: "Failed to upload cover photo" },
          { status: 500 }
        );
      }
    }

    try {
      // Refuse to create a second business for the same owner (e.g. a double submit).
      const { data: existingBusiness } = await supabase
        .from("business_information")
        .select("id")
        .eq("user_id", userId)
        .maybeSingle();

      if (existingBusiness) {
        return NextResponse.json(
          { success: false, error: "Business information already saved" },
          { status: 409 }
        );
      }

      // 1. Insert business information
      const { data: businessInfo, error: businessInfoError } = await supabase
        .from("business_information")
        .insert({
          user_id: userId,
          business_type: businessType,
          location: location,
          logo_url: logoUrl,
          cover_photo_url: coverPhotoUrl,
          description: description || null,
        })
        .select("id")
        .single();

      if (businessInfoError) {
        console.error("Business info insert error:", businessInfoError);
        throw new Error("Failed to save business information");
      }

      // 2. Insert business hours for each selected day with proper day format
      const businessHoursData = openingDays.map((day) => ({
        business_id: businessInfo.id,
        day_of_week: dayMapping[day] || day.toLowerCase(), // Convert 'Mon' to 'monday' etc.
        opening_time: openingTime,
        closing_time: closingTime,
        is_closed: false,
      }));

      const { error: hoursError } = await supabase
        .from("business_hours")
        .insert(businessHoursData);

      if (hoursError) {
        console.error("Business hours insert error:", hoursError);
        // Undo the business row so the owner can retry instead of hitting "already saved".
        await supabase.from("business_information").delete().eq("id", businessInfo.id);
        throw new Error("Failed to save business hours");
      }

      // 3. Only now mark first login as done. It used to be the first step, but the
      // route now requires first_login = true, so a failure above must leave the
      // owner able to retry.
      const { error: profileUpdateError } = await supabase
        .from("user_profiles")
        .update({ first_login: false })
        .eq("id", userId);

      if (profileUpdateError) {
        console.error("Profile update error:", profileUpdateError);
        throw new Error("Failed to update user profile");
      }

      return NextResponse.json({
        success: true,
        businessId: businessInfo.id,
        message: "Business information saved successfully",
      });
    } catch (error) {
      // Handle database errors
      console.error("Database operation error:", error);
      throw error;
    }
  } catch (error) {
    console.error("Business setup error:", error);
    return NextResponse.json(
      {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : "Failed to save business information",
      },
      { status: 500 }
    );
  }
}

// Helper function to validate image files
function validateImageFile(file: File, fileType: string): string | null {
  const MAX_SIZE = 5 * 1024 * 1024; // 5MB
  const ALLOWED_TYPES = ["image/jpeg", "image/jpg", "image/png", "image/webp"];

  if (!ALLOWED_TYPES.includes(file.type)) {
    return `Invalid ${fileType} format. Only JPG, PNG, and WebP are allowed.`;
  }

  if (file.size > MAX_SIZE) {
    return `${fileType} size exceeds 5MB limit.`;
  }

  return null;
}

// Helper function to upload images to Supabase Storage
async function uploadImageToSupabase(
  file: File,
  folder: string,
  userId: string
): Promise<string> {
  try {
    // Create unique filename
    const fileExt = file.name.split(".").pop() || "jpg";
    const fileName = `${userId}_${Date.now()}.${fileExt}`;
    const filePath = `${folder}/${fileName}`;

    // Determine bucket based on folder
    const bucket = "business-images";

    // Convert file to buffer
    const buffer = await file.arrayBuffer();

    // Upload to Supabase Storage
    const { data, error } = await supabase.storage
      .from(bucket)
      .upload(filePath, buffer, {
        contentType: file.type,
        cacheControl: "3600",
        upsert: false,
      });

    if (error) {
      console.error(`Supabase upload error (${folder}):`, error);
      throw new Error(`Failed to upload ${folder}`);
    }

    // Get public URL
    const {
      data: { publicUrl },
    } = supabase.storage.from(bucket).getPublicUrl(data.path);

    return publicUrl;
  } catch (error) {
    console.error(`Error uploading to Supabase (${folder}):`, error);
    throw new Error(
      `Failed to upload ${folder === "logos" ? "logo" : "cover photo"}`
    );
  }
}
