"use client";

import { useRef, useState, useEffect } from "react";
import Image from "next/image";
import { Camera, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import { autoCompressImage } from "@/lib/utils/image-compression";
import { validateImageFile } from "@/lib/utils/upload-with-compression";

interface ImageUploaderProps {
  coverPhoto: File | null;
  logo: File | null;
  existingCoverUrl?: string | null;
  existingLogoUrl?: string | null;
  onCoverPhotoChange: (file: File) => void;
  onLogoChange: (file: File) => void;
  uploading?: boolean;
  businessName?: string;
  /** A small card: a 16:9 cover with the logo at its lower left and no name (the page shows its own). */
  compact?: boolean;
}

export default function ImageUploader({
  coverPhoto,
  logo,
  existingCoverUrl,
  existingLogoUrl,
  onCoverPhotoChange,
  onLogoChange,
  uploading = false,
  businessName,
  compact = false,
}: ImageUploaderProps) {
  const coverPhotoInputRef = useRef<HTMLInputElement>(null);
  const logoInputRef = useRef<HTMLInputElement>(null);

  const [coverPreviewUrl, setCoverPreviewUrl] = useState<string | null>(null);
  const [logoPreviewUrl, setLogoPreviewUrl] = useState<string | null>(null);

  // Track locally created URLs to clean them up
  const locallyCreatedUrls = useRef({ cover: false, logo: false });

  useEffect(() => {
    // Set existing images as preview URLs
    if (existingCoverUrl && !coverPhoto) {
      setCoverPreviewUrl(existingCoverUrl);
      locallyCreatedUrls.current.cover = false;
    }
    if (existingLogoUrl && !logo) {
      setLogoPreviewUrl(existingLogoUrl);
      locallyCreatedUrls.current.logo = false;
    }
  }, [existingCoverUrl, existingLogoUrl, coverPhoto, logo]);

  // Cleanup object URLs on unmount
  useEffect(() => {
    const coverUrlToRevoke = locallyCreatedUrls.current.cover
      ? coverPreviewUrl
      : null;
    const logoUrlToRevoke = locallyCreatedUrls.current.logo
      ? logoPreviewUrl
      : null;

    return () => {
      if (coverUrlToRevoke) {
        URL.revokeObjectURL(coverUrlToRevoke);
      }
      if (logoUrlToRevoke) {
        URL.revokeObjectURL(logoUrlToRevoke);
      }
    };
  }, [coverPreviewUrl, logoPreviewUrl]);

  const handleCoverPhotoChange = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];

      // Validate file
      const validation = validateImageFile(file);
      if (!validation.valid) {
        alert(validation.error);
        return;
      }

      try {
        // Compress if needed
        const compressedFile = await autoCompressImage(file, {
          maxSizeKB: 800, // For cover photos, slightly smaller target
          maxWidth: 1920,
          maxHeight: 1080,
        });

        // Revoke previous URL if it was created locally
        if (coverPreviewUrl && locallyCreatedUrls.current.cover) {
          URL.revokeObjectURL(coverPreviewUrl);
        }

        const imageUrl = URL.createObjectURL(compressedFile);
        setCoverPreviewUrl(imageUrl);
        locallyCreatedUrls.current.cover = true;
        onCoverPhotoChange(compressedFile);
      } catch (error) {
        console.error("Error processing cover photo:", error);
        alert("Error processing image. Please try again.");
      }
    }
  };

  const handleLogoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];

      // Validate file
      const validation = validateImageFile(file);
      if (!validation.valid) {
        alert(validation.error);
        return;
      }

      try {
        // Compress if needed (logos should be smaller)
        const compressedFile = await autoCompressImage(file, {
          maxSizeKB: 500, // Smaller target for logos
          maxWidth: 800,
          maxHeight: 800,
        });

        // Revoke previous URL if it was created locally
        if (logoPreviewUrl && locallyCreatedUrls.current.logo) {
          URL.revokeObjectURL(logoPreviewUrl);
        }

        const imageUrl = URL.createObjectURL(compressedFile);
        setLogoPreviewUrl(imageUrl);
        locallyCreatedUrls.current.logo = true;
        onLogoChange(compressedFile);
      } catch (error) {
        console.error("Error processing logo:", error);
        alert("Error processing image. Please try again.");
      }
    }
  };

  const triggerCoverPhotoInput = () => {
    coverPhotoInputRef.current?.click();
  };

  const triggerLogoInput = () => {
    logoInputRef.current?.click();
  };

  const removeCoverPhoto = () => {
    if (coverPreviewUrl && locallyCreatedUrls.current.cover) {
      URL.revokeObjectURL(coverPreviewUrl);
    }
    setCoverPreviewUrl(null);
    locallyCreatedUrls.current.cover = false;
    if (coverPhotoInputRef.current) {
      coverPhotoInputRef.current.value = "";
    }
  };

  return (
    <div className="relative">
      {/* Hidden file inputs */}
      <input
        type="file"
        ref={coverPhotoInputRef}
        onChange={handleCoverPhotoChange}
        accept="image/*"
        className="hidden"
      />
      <input
        type="file"
        ref={logoInputRef}
        onChange={handleLogoChange}
        accept="image/*"
        className="hidden"
      />

      {/* Cover Photo */}
      <div
        className={
          compact
            ? "relative aspect-[16/9] w-full overflow-hidden rounded-xl bg-gray-100 group sm:aspect-[3/1] xl:aspect-[16/9] xl:[@media(max-height:860px)]:aspect-[5/2] xl:[@media(max-height:700px)]:aspect-[3/1]"
            : "relative w-full h-48 sm:h-56 md:h-64 lg:h-80 bg-gray-100 rounded-md md:rounded-lg overflow-hidden shadow-sm group"
        }
      >
        {coverPreviewUrl ? (
          <>
            <Image
              src={coverPreviewUrl}
              alt="Cover photo"
              fill
              className="object-cover"
              sizes="(max-width: 768px) 100vw, 50vw"
            />
            {/* Cover photo overlay */}
            <div className={compact ? "hidden" : "absolute inset-0 bg-black bg-opacity-0 group-hover:bg-opacity-30 transition-all duration-200 flex items-center justify-center"}>
              <div className="opacity-0 group-hover:opacity-100 transition-opacity duration-200 flex gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={triggerCoverPhotoInput}
                  disabled={uploading}
                  className="bg-white/90 hover:bg-white text-gray-900"
                >
                  <Camera className="h-4 w-4 mr-1" />
                  Change
                </Button>
                {(coverPhoto || existingCoverUrl) && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={removeCoverPhoto}
                    disabled={uploading}
                    className="bg-white/90 hover:bg-white text-gray-900"
                  >
                    <X className="h-4 w-4 mr-1" />
                    Remove
                  </Button>
                )}
              </div>
            </div>
          </>
        ) : (
          <button
            type="button"
            onClick={triggerCoverPhotoInput}
            className="flex h-full w-full cursor-pointer flex-col items-center justify-center pb-10 transition-colors hover:bg-gray-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <Upload aria-hidden className="mb-2 h-8 w-8 text-gray-500" />
            <span className="px-4 text-center text-sm text-gray-600">
              Click to upload cover photo
              <br />
              <span className="text-xs">(Max 5MB, JPG/PNG)</span>
            </span>
          </button>
        )}

        {compact && coverPreviewUrl && (
          <button
            type="button"
            onClick={triggerCoverPhotoInput}
            disabled={uploading}
            className="absolute bottom-2 right-2 inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-white/95 px-3 text-sm font-medium text-gray-900 shadow-sm transition-colors hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          >
            <Camera className="h-4 w-4" aria-hidden />
            Change cover
          </button>
        )}

        {/* Upload progress indicator */}
        {uploading && (
          <div className="absolute inset-0 bg-black bg-opacity-50 flex items-center justify-center">
            <div className="bg-white rounded-lg p-4 flex items-center gap-3">
              <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-primary"></div>
              <span className="text-gray-700">Uploading...</span>
            </div>
          </div>
        )}
      </div>

      {/* Logo - Centered and Larger */}
      <div
        className={
          compact
            ? "absolute -bottom-10 left-5 size-20 bg-white rounded-full shadow-md overflow-hidden border-4 border-white group"
            : "absolute -bottom-8 left-1/2 -translate-x-1/2 w-24 h-24 sm:w-28 sm:h-28 md:w-32 md:h-32 lg:w-36 lg:h-36 bg-white rounded-full shadow-lg overflow-hidden border-4 border-white group"
        }
      >
        {logoPreviewUrl ? (
          <>
            <Image
              src={logoPreviewUrl}
              alt="Business logo"
              fill
              className="object-cover"
              sizes="(max-width: 640px) 96px, (max-width: 768px) 112px, (max-width: 1024px) 128px, 144px"
            />
            {/* Logo overlay */}
            <div className={compact ? "hidden" : "absolute inset-0 bg-black bg-opacity-0 group-hover:bg-opacity-50 transition-all duration-200 flex items-center justify-center"}>
              <div className="opacity-0 group-hover:opacity-100 transition-opacity duration-200">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={triggerLogoInput}
                  disabled={uploading}
                  className="p-2 h-auto bg-white/90 hover:bg-white text-gray-900"
                >
                  <Camera className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </>
        ) : (
          <button
            type="button"
            onClick={triggerLogoInput}
            aria-label="Upload your logo"
            className="flex h-full w-full cursor-pointer items-center justify-center rounded-full bg-gray-100 transition-colors hover:bg-gray-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <Camera aria-hidden className="h-8 w-8 text-gray-500 sm:h-10 sm:w-10" />
          </button>
        )}
      </div>

      {compact && logoPreviewUrl && (
        <button
          type="button"
          onClick={triggerLogoInput}
          disabled={uploading}
          aria-label="Change logo"
          className="absolute -bottom-10 left-[4.25rem] grid size-8 place-items-center rounded-full border-2 border-white bg-gray-900 text-white shadow-sm transition-colors hover:bg-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        >
          <Camera className="h-4 w-4" aria-hidden />
        </button>
      )}

      {/* NEW: Business Name Display - Below Logo */}
      {businessName && (
        <div className="absolute -bottom-20 left-1/2 -translate-x-1/2 text-center">
          <h2 className="text-lg sm:text-xl md:text-2xl font-bold text-gray-900 whitespace-nowrap">
            {businessName}
          </h2>
        </div>
      )}
    </div>
  );
}
