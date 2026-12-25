"use client";

import Image from "next/image";

import AuthMessage from "@/components/auth/AuthMessage";
import { errorClass, labelClass } from "@/components/ui/field-styles";
import ImageUploader from "@/components/ui/ImageUploader";
import InputField from "@/components/ui/InputField";
import LocationInput from "@/components/ui/LocationButton";
import OpeningDaysSelector from "@/components/ui/OpeningDaysSelector";
import SelectField from "@/components/ui/SelectField";
import { Button } from "@/components/ui/shadcn-button";
import TimeSelector from "@/components/ui/TimeSelector";
import { useAuth } from "@/components/AuthProvider";
import { compressFileForUpload } from "@/lib/utils/file-compression";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { BUSINESS_TYPES } from "@/lib/business-types";

export default function InformationSetupPage() {
  const router = useRouter();
  const { refreshSession } = useAuth();
  const [user, setUser] = useState<{ id: string; email?: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Fixed the type to allow undefined values
  const [fieldErrors, setFieldErrors] = useState<
    Record<string, string | undefined>
  >({});

  const [formData, setFormData] = useState({
    businessName: "",
    email: "",
    phoneNumber: "",
    businessType: "",
    location: "",
    openingDays: [] as string[],
    openingTime: "09:00 AM",
    closingTime: "08:00 PM",
    description: "",
    coverPhoto: null as File | null,
    logo: null as File | null,
  });

  // Check if user is authenticated and on first login
  useEffect(() => {
    async function checkAuth() {
      try {
        setLoading(true);
        const res = await fetch("/api/auth/me", { cache: "no-store" });
        const { user, profile } = await res.json();

        if (!user || !profile) {
          setError("Not authenticated");
          router.push("/login");
          return;
        }

        setUser(user);

        // If not first login, redirect to appropriate dashboard
        if (!profile.first_login) {
          if (profile.role === "super-admin") {
            router.push("/super-admin-dashboard/dashboard");
          } else {
            router.push("/owner-dashboard/dashboard");
          }
          return;
        }

        // Pre-fill known data
        setFormData((prev) => ({
          ...prev,
          businessName: profile.business_name || "",
          phoneNumber: profile.phone_number || "",
          email: user.email || "",
        }));
      } catch (err) {
        console.error("Auth error:", err);
        setError("Authentication error. Please try logging in again.");
      } finally {
        setLoading(false);
      }
    }

    checkAuth();
  }, [router]);

  // Basic form validation
  const validateForm = () => {
    const errors: Record<string, string | undefined> = {};

    if (!formData.businessType) {
      errors.businessType = "Please select a business type";
    }

    if (!formData.location) {
      errors.location = "Please enter your business location";
    }

    if (formData.openingDays.length === 0) {
      errors.openingDays = "Please select at least one opening day";
    }

    if (!formData.openingTime) {
      errors.openingTime = "Please select an opening time";
    }

    if (!formData.closingTime) {
      errors.closingTime = "Please select a closing time";
    }

    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleChange = (
    e: React.ChangeEvent<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >,
  ) => {
    const { name, value } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: value,
    }));

    // Clear field error when user makes changes
    if (fieldErrors[name]) {
      setFieldErrors({
        ...fieldErrors,
        [name]: undefined,
      });
    }
  };

  const handleDaySelection = (day: string) => {
    setFormData((prev) => {
      const newDays = prev.openingDays.includes(day)
        ? prev.openingDays.filter((d) => d !== day)
        : [...prev.openingDays, day];

      return {
        ...prev,
        openingDays: newDays,
      };
    });

    // Clear error when days are selected
    if (fieldErrors.openingDays) {
      setFieldErrors({
        ...fieldErrors,
        openingDays: undefined,
      });
    }
  };

  const handlePresetDays = (preset: "all" | "weekdays" | "weekends") => {
    let newDays: string[] = [];

    if (preset === "all") {
      newDays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    } else if (preset === "weekdays") {
      newDays = ["Mon", "Tue", "Wed", "Thu", "Fri"];
    } else if (preset === "weekends") {
      newDays = ["Sat", "Sun"];
    }

    setFormData((prev) => ({
      ...prev,
      openingDays: newDays,
    }));

    // Clear error when days are selected
    if (fieldErrors.openingDays) {
      setFieldErrors({
        ...fieldErrors,
        openingDays: undefined,
      });
    }
  };

  const handleLogoChange = (file: File) => {
    setFormData((prev) => ({
      ...prev,
      logo: file,
    }));

    // Clear error
    if (fieldErrors.logo) {
      setFieldErrors({
        ...fieldErrors,
        logo: undefined,
      });
    }
  };

  const handleCoverPhotoChange = (file: File) => {
    setFormData((prev) => ({
      ...prev,
      coverPhoto: file,
    }));

    // Clear error
    if (fieldErrors.coverPhoto) {
      setFieldErrors({
        ...fieldErrors,
        coverPhoto: undefined,
      });
    }
  };

  const handleLocationChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { value } = e.target;
    setFormData((prev) => ({
      ...prev,
      location: value,
    }));

    // Clear field error
    if (fieldErrors.location) {
      setFieldErrors({
        ...fieldErrors,
        location: undefined,
      });
    }
  };

  const handleMapClick = () => {
    // Map functionality placeholder
  };

  // Handle form submission
  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();

    if (submitting) return;

    // Clear previous errors
    setError(null);

    // Validate form
    if (!validateForm()) {
      return;
    }

    try {
      setSubmitting(true);

      // Create form data for submission
      const submitFormData = new FormData();
      if (!user) {
        throw new Error("User not authenticated");
      }
      submitFormData.append("businessType", formData.businessType);
      submitFormData.append("location", formData.location);
      formData.openingDays.forEach((day) => {
        submitFormData.append("openingDays", day);
      });
      submitFormData.append("openingTime", formData.openingTime);
      submitFormData.append("closingTime", formData.closingTime);
      submitFormData.append("description", formData.description || "");

      // Compress and add files if they exist
      try {
        if (formData.logo) {
          const compressedLogo = await compressFileForUpload(
            formData.logo,
            "profile-image",
          );
          submitFormData.append("logo", compressedLogo);
        }

        if (formData.coverPhoto) {
          const compressedCoverPhoto = await compressFileForUpload(
            formData.coverPhoto,
            "profile-image",
          );
          submitFormData.append("coverPhoto", compressedCoverPhoto);
        }
      } catch (compressionError) {
        setFieldErrors({
          ...fieldErrors,
          logo:
            compressionError instanceof Error
              ? compressionError.message
              : "Failed to compress image. Please use a smaller file.",
        });
        setSubmitting(false);
        return;
      }

      // Submit to API
      const response = await fetch("/api/info-setup", {
        method: "POST",
        body: submitFormData,
      });

      const result = await response.json();

      if (!result.success) {
        setError(result.error || "Failed to save business information");
        setSubmitting(false);
        return;
      }

      // first_login just flipped; refresh the provider so the route guard does not send us back here
      await refreshSession();
      router.push("/owner-dashboard/dashboard");
    } catch (err) {
      console.error("Setup submission error:", err);
      setError("Failed to save business information");
      setSubmitting(false);
    }
  }

  const handleCancel = () => {
    router.push("/login");
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary mx-auto"></div>
          <p className="mt-4 text-gray-600">Loading...</p>
        </div>
      </div>
    );
  }

  if (error && !user) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <p className="text-red-600">{error}</p>
          <Button onClick={() => router.push("/login")} className="mt-4">
            Back to Login
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh w-full bg-white font-sans">
      <header className="border-b border-copper-100">
        <div className="mx-auto flex h-16 max-w-3xl items-center gap-3 px-5 sm:px-8">
          <Image src="/tzs-logo.png" alt="" width={190} height={215} className="h-11 w-auto" />
          <span className="font-heading text-lg font-bold tracking-[-0.02em] text-serve-strong">Toh Zawa Sho</span>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-5 py-10 sm:px-8 sm:py-14">
        <h1 className="text-balance text-3xl font-bold leading-[1.15] tracking-[-0.03em] text-serve-strong sm:text-4xl">
          Tell guests about your restaurant
        </h1>
        <p className="mb-10 mt-3 max-w-[60ch] text-pretty leading-relaxed text-serve">
          Your guests see this at the top of your menu. You can change it later on your Profile page.
        </p>

        {error && <AuthMessage tone="error">{error}</AuthMessage>}

        <form onSubmit={handleSubmit} className="space-y-10">
          <SelectField
            label="Type of business"
            name="businessType"
            options={[...BUSINESS_TYPES]}
            value={formData.businessType}
            onChange={handleChange}
            error={fieldErrors.businessType}
          />

          <fieldset>
            <legend className={labelClass}>Cover photo and logo</legend>
            <div className="pb-8">
              <ImageUploader
                logo={formData.logo}
                coverPhoto={formData.coverPhoto}
                onLogoChange={handleLogoChange}
                onCoverPhotoChange={handleCoverPhotoChange}
              />
            </div>
            {(fieldErrors.logo || fieldErrors.coverPhoto) && (
              <p role="alert" className={errorClass}>
                {fieldErrors.logo || fieldErrors.coverPhoto}
              </p>
            )}
          </fieldset>

          <LocationInput
            value={formData.location}
            onChange={handleLocationChange}
            onMapClick={handleMapClick}
            error={fieldErrors.location}
          />

          <OpeningDaysSelector
            selectedDays={formData.openingDays}
            onChange={handleDaySelection}
            onPresetSelect={handlePresetDays}
            error={fieldErrors.openingDays}
          />

          <div className="grid grid-cols-2 gap-4">
            <TimeSelector
              label="Opens at"
              name="openingTime"
              value={formData.openingTime}
              onChange={handleChange}
              error={fieldErrors.openingTime}
            />
            <TimeSelector
              label="Closes at"
              name="closingTime"
              value={formData.closingTime}
              onChange={handleChange}
              error={fieldErrors.closingTime}
            />
          </div>

          <InputField
            label="A few words about it (you can skip this)"
            name="description"
            type="text"
            value={formData.description}
            onChange={handleChange}
          />

          <div className="flex flex-col-reverse gap-3 border-t border-copper-200 pt-8 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              onClick={handleCancel}
              disabled={submitting}
              className="h-12 px-6 text-base md:h-12"
            >
              Cancel
            </Button>
            <Button type="submit" disabled={submitting} className="h-12 px-8 text-base md:h-12">
              {submitting ? "Saving..." : "Save and open the dashboard"}
            </Button>
          </div>
        </form>
      </main>
    </div>
  );
}
