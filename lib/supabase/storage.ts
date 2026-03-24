// lib/supabase/storage.ts
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createClient } from "@supabase/supabase-js";

interface StorageUploadResult {
  success: boolean;
  url?: string;
  path?: string;
  error?: string;
}

/**
 * Upload a file to Supabase Storage (for authenticated users)
 * @param file - The file to upload
 * @param bucket - The storage bucket name
 * @param folder - Optional folder within the bucket
 * @param customFileName - Optional custom file name (if not provided, uses original name)
 */
export async function uploadFileToSupabase(
  file: File,
  bucket: string,
  folder: string = "",
  customFileName?: string,
  options?: { cacheControl?: string },
): Promise<StorageUploadResult> {
  try {
    const supabase = await createSupabaseServerClient();

    // Get current user
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return { success: false, error: "User not authenticated" };
    }

    // Generate file path
    const fileName = customFileName || file.name;
    const filePath = folder ? `${folder}/${fileName}` : fileName;
    const cacheControl = options?.cacheControl || "3600";

    // Convert file to ArrayBuffer for upload
    const arrayBuffer = await file.arrayBuffer();

    // Upload file to Supabase Storage
    const { data, error } = await supabase.storage
      .from(bucket)
      .upload(filePath, arrayBuffer, {
        contentType: file.type,
        cacheControl,
        upsert: false, // Don't overwrite existing files
      });

    if (error) {
      console.error("Supabase storage upload error:", error);
      return {
        success: false,
        error: error.message || "Failed to upload file",
      };
    }

    // Get public URL for the uploaded file
    const {
      data: { publicUrl },
    } = supabase.storage.from(bucket).getPublicUrl(data.path);

    return {
      success: true,
      url: publicUrl,
      path: data.path,
    };
  } catch (error) {
    console.error("Upload error:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "An unexpected error occurred",
    };
  }
}

/**
 * Upload a file to Supabase Storage using service role (for unauthenticated uploads like signup)
 * @param file - The file to upload
 * @param bucket - The storage bucket name
 * @param folder - Optional folder within the bucket
 * @param customFileName - Optional custom file name (if not provided, uses original name)
 */
export async function uploadFileWithServiceRole(
  file: File,
  bucket: string,
  folder: string = "",
  customFileName?: string,
  options?: { cacheControl?: string },
): Promise<StorageUploadResult> {
  try {
    // Create Supabase client with service role key
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;

    if (!supabaseUrl || !supabaseServiceKey) {
      return {
        success: false,
        error: "Supabase configuration missing",
      };
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Generate file path
    const fileName = customFileName || file.name;
    const filePath = folder ? `${folder}/${fileName}` : fileName;
    const cacheControl = options?.cacheControl || "3600";

    // Convert file to ArrayBuffer for upload
    const arrayBuffer = await file.arrayBuffer();

    // Upload file to Supabase Storage
    const { data, error } = await supabase.storage
      .from(bucket)
      .upload(filePath, arrayBuffer, {
        contentType: file.type,
        cacheControl,
        upsert: false, // Don't overwrite existing files
      });

    if (error) {
      console.error("Supabase storage upload error:", error);
      return {
        success: false,
        error: error.message || "Failed to upload file",
      };
    }

    // Get public URL for the uploaded file
    const {
      data: { publicUrl },
    } = supabase.storage.from(bucket).getPublicUrl(data.path);

    return {
      success: true,
      url: publicUrl,
      path: data.path,
    };
  } catch (error) {
    console.error("Upload error:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "An unexpected error occurred",
    };
  }
}

/**
 * Delete a file from Supabase Storage
 * @param bucket - The storage bucket name
 * @param filePath - The path to the file in the bucket
 */
export async function deleteFileFromSupabase(
  bucket: string,
  filePath: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const supabase = await createSupabaseServerClient();

    const { error } = await supabase.storage.from(bucket).remove([filePath]);

    if (error) {
      console.error("Supabase storage delete error:", error);
      return {
        success: false,
        error: error.message || "Failed to delete file",
      };
    }

    return { success: true };
  } catch (error) {
    console.error("Delete error:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "An unexpected error occurred",
    };
  }
}

/**
 * Generate a unique file name with timestamp
 * @param originalName - Original file name
 * @param prefix - Optional prefix for the file name
 */
export function generateUniqueFileName(
  originalName: string,
  prefix?: string,
): string {
  const timestamp = Date.now();
  const extension = originalName.split(".").pop();
  const cleanPrefix = prefix ? prefix.replace(/[^a-zA-Z0-9]/g, "_") : "file";
  return `${cleanPrefix}_${timestamp}.${extension}`;
}

/**
 * Validate business license file
 */
export function validateBusinessLicenseFile(file: File): {
  valid: boolean;
  error?: string;
} {
  const allowedTypes = [
    "application/pdf",
    "image/jpeg",
    "image/png",
    "image/jpg",
  ];
  const maxSize = 5 * 1024 * 1024; // 5MB

  if (!allowedTypes.includes(file.type)) {
    return {
      valid: false,
      error: "Please upload a PDF, JPG, or PNG file",
    };
  }

  if (file.size > maxSize) {
    return {
      valid: false,
      error: "File size must be less than 5MB",
    };
  }

  return { valid: true };
}

/**
 * Validate menu item image file
 */
export function validateMenuItemImage(file: File): {
  valid: boolean;
  error?: string;
} {
  const allowedTypes = ["image/jpeg", "image/png", "image/jpg", "image/webp"];
  const maxSize = 2 * 1024 * 1024; // 2MB

  if (!allowedTypes.includes(file.type)) {
    return {
      valid: false,
      error: "Please upload a JPG, PNG, or WebP image",
    };
  }

  if (file.size > maxSize) {
    return {
      valid: false,
      error: "Image size must be less than 2MB",
    };
  }

  return { valid: true };
}
