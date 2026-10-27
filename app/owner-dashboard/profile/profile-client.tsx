"use client";

import AccountInfo from "./_components/accountInfo";
import ImageUploader from "@/components/ui/ImageUploader";
import { useState, useEffect, useCallback, useRef } from "react";
// import PasswordCard from "./_components/passwordCard"; // Commented out for future use
import {
  getProfileData,
  updateProfileData,
  type ProfileData,
} from "@/lib/actions/profile/actions";
import { getSidebarData } from "@/lib/actions/user/actions"; // NEW: Import getSidebarData
import toast from "react-hot-toast";
import { compressFileForUpload } from "@/lib/utils/file-compression";

export default function ProfileClient({
  initialProfile,
  initialBusinessName,
}: {
  /** Loaded on the server; null makes the page fetch it itself. */
  initialProfile: ProfileData | null;
  initialBusinessName: string;
}) {
  const [formData, setFormData] = useState({
    coverPhoto: null as File | null,
    logo: null as File | null,
  });

  const [existingImages, setExistingImages] = useState({
    coverPhotoUrl: initialProfile?.cover_photo_url ?? (null as string | null),
    logoUrl: initialProfile?.logo_url ?? (null as string | null),
  });

  const [businessName, setBusinessName] = useState<string>(initialBusinessName);
  const [loading, setLoading] = useState(initialProfile === null);
  const hasInitialData = useRef(initialProfile !== null);
  const [uploadingImages, setUploadingImages] = useState(false);

  // Load existing profile images and business name
  useEffect(() => {
    // The server already supplied the profile and business name.
    if (hasInitialData.current) {
      hasInitialData.current = false;
      return;
    }
    async function loadProfileData() {
      try {
        setLoading(true);

        // Fetch profile images
        const profileResult = await getProfileData();
        if (profileResult.success && profileResult.data) {
          setExistingImages({
            coverPhotoUrl: profileResult.data.cover_photo_url,
            logoUrl: profileResult.data.logo_url,
          });
        }

        // NEW: Fetch business name from sidebar data
        const sidebarResult = await getSidebarData();
        if (sidebarResult.success && sidebarResult.data) {
          setBusinessName(sidebarResult.data.businessName);
        }
      } catch (error) {
        console.error("Error loading profile data:", error);
      } finally {
        setLoading(false);
      }
    }

    loadProfileData();
  }, []);

  const handleCoverPhotoChange = (file: File) => {
    setFormData((prev) => ({
      ...prev,
      coverPhoto: file,
    }));
  };

  const handleLogoChange = (file: File) => {
    setFormData((prev) => ({
      ...prev,
      logo: file,
    }));
  };

  const handleImageUpload = useCallback(async () => {
    if (!formData.coverPhoto && !formData.logo) {
      return;
    }

    try {
      setUploadingImages(true);

      // Compress images before upload
      let compressedCoverPhoto = null;
      let compressedLogo = null;

      try {
        compressedCoverPhoto = formData.coverPhoto
          ? await compressFileForUpload(formData.coverPhoto, "profile-image")
          : null;

        compressedLogo = formData.logo
          ? await compressFileForUpload(formData.logo, "profile-image")
          : null;
      } catch (compressionError) {
        toast.error(
          compressionError instanceof Error
            ? compressionError.message
            : "Failed to compress image. Please use a smaller file."
        );
        setUploadingImages(false);
        return;
      }

      const updateData = {
        coverPhoto: compressedCoverPhoto,
        logo: compressedLogo,
      };

      const result = await updateProfileData(updateData);

      if (result.success) {
        toast.success("Images updated successfully!");

        // Reload images to get updated URLs
        const refreshResult = await getProfileData();
        if (refreshResult.success && refreshResult.data) {
          setExistingImages({
            coverPhotoUrl: refreshResult.data.cover_photo_url,
            logoUrl: refreshResult.data.logo_url,
          });
        }

        // Clear form data
        setFormData({
          coverPhoto: null,
          logo: null,
        });
      } else {
        toast.error(result.error || "Failed to update images");
      }
    } catch (error) {
      console.error("Error uploading images:", error);
      toast.error("An unexpected error occurred");
    } finally {
      setUploadingImages(false);
    }
  }, [formData.coverPhoto, formData.logo]);

  // Auto-upload when files are selected
  useEffect(() => {
    if (formData.coverPhoto || formData.logo) {
      handleImageUpload();
    }
  }, [formData.coverPhoto, formData.logo, handleImageUpload]);

  return (
    <div className="min-h-screen bg-gray-50 lg:bg-white">
      {/* Mobile Layout */}
      <div className="lg:hidden">
        <div className="bg-white">
          {/* Image Uploader for Mobile */}
          <div className="p-4 pb-24">
            {" "}
            {/* NEW: Added extra bottom padding for business name */}
            {loading ? (
              <div className="flex items-center justify-center h-64">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
              </div>
            ) : (
              <ImageUploader
                coverPhoto={formData.coverPhoto}
                logo={formData.logo}
                existingCoverUrl={existingImages.coverPhotoUrl}
                existingLogoUrl={existingImages.logoUrl}
                onCoverPhotoChange={handleCoverPhotoChange}
                onLogoChange={handleLogoChange}
                uploading={uploadingImages}
                businessName={businessName}
              />
            )}
          </div>

          {/* Account Info for Mobile */}
          <div className="p-4">
            <AccountInfo initialData={initialProfile} />
          </div>
        </div>
      </div>

      {/* Desktop Layout */}
      <div className="hidden lg:block">
        <div className="w-full grid grid-cols-1 lg:grid-cols-2 gap-8 p-6 max-w-7xl mx-auto">
          {/* Left Column - Image Uploader */}
          <div className="lg:sticky lg:top-8 lg:h-fit">
            <div className="pb-24">
              {" "}
              {/* NEW: Added extra bottom padding for business name */}
              {loading ? (
                <div className="flex items-center justify-center h-64">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
                </div>
              ) : (
                <ImageUploader
                  coverPhoto={formData.coverPhoto}
                  logo={formData.logo}
                  existingCoverUrl={existingImages.coverPhotoUrl}
                  existingLogoUrl={existingImages.logoUrl}
                  onCoverPhotoChange={handleCoverPhotoChange}
                  onLogoChange={handleLogoChange}
                  uploading={uploadingImages}
                  businessName={businessName} // NEW: Pass business name
                />
              )}
            </div>
          </div>

          {/* Right Column - Account Info */}
          <div className="lg:col-span-1">
            <AccountInfo initialData={initialProfile} />
          </div>
        </div>
      </div>
    </div>
  );
}
