"use server";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  saveBusinessInfo,
  uploadBusinessImage,
} from "@/lib/business/setup";
import { BusinessSetupData } from "@/lib/validations/information-setup/setup";
import { redirect } from "next/navigation";

// Helper action to complete setup and redirect
export async function completeBusinessSetupAction(
  formData: FormData,
): Promise<void> {
  // UPDATED: Use new server client
  const supabase = await createSupabaseServerClient();

  // Get the current user
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    throw new Error("Not authenticated");
  }

  // Get form data
  const businessType = formData.get("businessType") as string;
  const location = formData.get("location") as string;
  const openingDays = formData.getAll("openingDays") as string[];
  const openingTime = formData.get("openingTime") as string;
  const closingTime = formData.get("closingTime") as string;
  const description = formData.get("description") as string;
  const logo = formData.get("logo") as File;
  const coverPhoto = formData.get("coverPhoto") as File;

  // Upload images if provided
  let logoUrl: string | undefined;
  let coverPhotoUrl: string | undefined;

  if (logo && logo.size > 0) {
    const logoUploadResult = await uploadBusinessImage(user.id, logo, "logos");
    if (logoUploadResult.success) {
      logoUrl = logoUploadResult.url;
    }
  }

  if (coverPhoto && coverPhoto.size > 0) {
    const coverUploadResult = await uploadBusinessImage(
      user.id,
      coverPhoto,
      "covers",
    );
    if (coverUploadResult.success) {
      coverPhotoUrl = coverUploadResult.url;
    }
  }

  // Save business information
  const businessData: BusinessSetupData = {
    businessType,
    location,
    openingDays,
    openingTime,
    closingTime,
    description,
    logo: null, // We've already processed the files
    coverPhoto: null, // We've already processed the files
  };

  const result = await saveBusinessInfo(
    user.id,
    businessData,
    logoUrl,
    coverPhotoUrl,
  );

  if (!result.success) {
    throw new Error(result.error || "Failed to save business information");
  }

  // Redirect to dashboard page
  redirect("/owner-dashboard/dashboard");
}
