// app/api/info-setup/route.ts
import { getSessionUser } from "@/lib/auth/session";
import { createDbClient } from "@/lib/db/pgrest";
import { NextRequest, NextResponse } from "next/server";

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

const supabase = createDbClient();

export async function POST(request: NextRequest) {
  try {
    // The account being set up is always the signed-in user, never an id from the request
    const sessionUser = await getSessionUser();
    if (!sessionUser) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 }
      );
    }
    const userId = sessionUser.id;

    // Setup is a one-time step for a fresh owner account
    const { data: profile } = await supabase
      .from("user_profiles")
      .select("first_login, role")
      .eq("id", userId)
      .single();
    if (!profile || profile.role !== "restaurant-owner" || !profile.first_login) {
      return NextResponse.json(
        { success: false, error: "Business setup is already complete" },
        { status: 403 }
      );
    }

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
      // 1. First update user_profiles to mark first_login as false
      const { error: profileUpdateError } = await supabase
        .from("user_profiles")
        .update({ first_login: false })
        .eq("id", userId);

      if (profileUpdateError) {
        console.error("Profile update error:", profileUpdateError);
        throw new Error("Failed to update user profile");
      }

      // 2. Insert business information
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

      // 3. Insert business hours for each selected day with proper day format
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
        throw new Error("Failed to save business hours");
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
