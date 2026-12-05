// app/api/upload-image/route.ts
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { FORBIDDEN_MESSAGE, OWNER_ONLY, requirePermission, requireRole } from "@/lib/auth/roles";
import { NextRequest, NextResponse } from "next/server";

export async function POST(request: NextRequest) {
  try {
    // Get authenticated user. Menu photos are for whoever may edit the menu (the owner, a restaurant admin, a waiter
    // the owner has allowed); logos and covers stay the owner's. A kitchen, a waiter without that permission or an
    // unknown role gets 403. (No business is needed yet for the owner: the first business setup uploads before one exists.)
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const menuAccess = await requirePermission("menu:edit");
    const access = menuAccess.ok ? menuAccess : await requireRole(OWNER_ONLY, { needBusiness: false });
    if (!access.ok) {
      return NextResponse.json({ error: access.error }, { status: 403 });
    }

    // Parse form data (supports both FormData and JSON)
    const contentType = request.headers.get("content-type") || "";
    let folder: string;
    let file: File | null = null;

    if (contentType.includes("application/json")) {
      // JSON approach (used by menu items)
      const body = await request.json();
      const {
        fileName,
        folderName,
        base64Content,
        contentType: fileType,
      } = body;

      if (!fileName || !folderName || !base64Content || !fileType) {
        return NextResponse.json(
          { error: "Missing required fields" },
          { status: 400 },
        );
      }

      folder = folderName;

      // Validate folder
      const validFolders = ["logos", "covers", "menu-items"];
      if (!validFolders.includes(folder)) {
        return NextResponse.json(
          {
            error: `Invalid folder. Must be one of: ${validFolders.join(", ")}`,
          },
          { status: 400 },
        );
      }
      if (access.role !== "restaurant-owner" && folder !== "menu-items") {
        return NextResponse.json({ error: FORBIDDEN_MESSAGE }, { status: 403 });
      }

      // Convert base64 to buffer
      const binaryString = Buffer.from(base64Content, "base64").toString(
        "binary",
      );
      const bytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }

      // Upload to Supabase Storage
      const bucket = "business-images";
      const filePath = `${folder}/${fileName}`;

      const { data, error } = await supabase.storage
        .from(bucket)
        .upload(filePath, bytes, {
          contentType: fileType,
          cacheControl: "31536000",
          upsert: false,
        });

      if (error) {
        console.error("Supabase upload error:", error);
        return NextResponse.json(
          { error: "Failed to upload image" },
          { status: 500 },
        );
      }

      // Get public URL
      const {
        data: { publicUrl },
      } = supabase.storage.from(bucket).getPublicUrl(data.path);

      return NextResponse.json({
        success: true,
        url: publicUrl,
      });
    } else {
      // FormData approach
      const formData = await request.formData();
      file = formData.get("file") as File;
      folder = (formData.get("folder") as string) || "menu-items";

      if (!file) {
        return NextResponse.json(
          { error: "No file provided" },
          { status: 400 },
        );
      }

      // Validate folder
      const validFolders = ["logos", "covers", "menu-items"];
      if (!validFolders.includes(folder)) {
        return NextResponse.json(
          {
            error: `Invalid folder. Must be one of: ${validFolders.join(", ")}`,
          },
          { status: 400 },
        );
      }
      if (access.role !== "restaurant-owner" && folder !== "menu-items") {
        return NextResponse.json({ error: FORBIDDEN_MESSAGE }, { status: 403 });
      }

      // Convert file to buffer
      const buffer = await file.arrayBuffer();

      // Upload to Supabase Storage
      const bucket = "business-images";
      const fileExt = file.name.split(".").pop() || "jpg";
      const fileName = `${user.id}_${Date.now()}.${fileExt}`;
      const filePath = `${folder}/${fileName}`;

      const { data, error } = await supabase.storage
        .from(bucket)
        .upload(filePath, buffer, {
          contentType: file.type,
          cacheControl: "31536000",
          upsert: false,
        });

      if (error) {
        console.error("Supabase upload error:", error);
        return NextResponse.json(
          { error: "Failed to upload image" },
          { status: 500 },
        );
      }

      // Get public URL
      const {
        data: { publicUrl },
      } = supabase.storage.from(bucket).getPublicUrl(data.path);

      return NextResponse.json({
        success: true,
        url: publicUrl,
      });
    }
  } catch (error) {
    console.error("Error uploading image:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to upload image",
        success: false,
      },
      { status: 500 },
    );
  }
}
