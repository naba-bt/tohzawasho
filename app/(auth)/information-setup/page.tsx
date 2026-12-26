"use client";

import { Clock, ImageIcon, Store } from "lucide-react";

import { submitClass } from "@/components/auth/auth-styles";
import AuthLayout from "@/components/auth/AuthLayout";
import AuthMessage from "@/components/auth/AuthMessage";
import { focusFirstError } from "@/components/auth/focus-first-error";
import FormContainer from "@/components/auth/FormContainer";
import StepBar from "@/components/auth/StepBar";
import StepButtons from "@/components/auth/StepButtons";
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
import { useEffect, useRef, useState } from "react";
import { BUSINESS_TYPES } from "@/lib/business-types";
import { cn } from "@/lib/utils";

/** The form comes in three short parts. Each names the fields that must be right before you go on. */
const STEPS = [
  {
    name: "Restaurant",
    icon: Store,
    title: "Tell us about your restaurant",
    text: "You can change all of this later on your Profile page.",
    fields: ["businessType", "location"],
  },
  {
    name: "Opening hours",
    icon: Clock,
    title: "When are you open?",
    text: "Choose the days first, then the hours.",
    fields: ["openingDays", "openingTime", "closingTime"],
  },
  {
    name: "Photos",
    icon: ImageIcon,
    title: "Add your photos",
    text: "You can skip this and add them later on your Profile page.",
    fields: [],
  },
];

export default function InformationSetupPage() {
  const [step, setStep] = useState(1);
  // The way you went last: 0 until you have changed the step, so nothing moves on the first view.
  const [moved, setMoved] = useState(0);
  const form = useRef<HTMLFormElement>(null);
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
          setError("You are signed out.");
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
        setError("Something went wrong while opening your account.");
      } finally {
        setLoading(false);
      }
    }

    checkAuth();
  }, [router]);

  // Basic form validation
  const findErrors = () => {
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

    return errors;
  };

  // The first part with a problem opens, up to and with the one you are on.
  const checkUpTo = (last: number) => {
    const errors = findErrors();
    const wrong = STEPS.slice(0, last).findIndex((s) => s.fields.some((f) => errors[f]));
    if (wrong === -1) {
      setFieldErrors({});
      return true;
    }
    setFieldErrors(Object.fromEntries(STEPS[wrong].fields.map((f) => [f, errors[f]])));
    setStep(wrong + 1);
    focusFirstError(form.current);
    return false;
  };

  const openStep = (to: number) => {
    setFieldErrors({});
    setMoved(to > step ? 1 : -1);
    setStep(to);
    window.scrollTo({ top: 0 });
  };

  // A new part is ready for the keyboard at its first field.
  useEffect(() => {
    if (moved === 0) return;
    form.current
      ?.querySelector<HTMLElement>(`[data-part="${step}"] :is(select, button, input:not([type="file"]))`)
      ?.focus({ preventScroll: true });
  }, [step, moved]);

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

    if (!checkUpTo(step)) return;
    if (step < STEPS.length) {
      openStep(step + 1);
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

  /** All three parts stay on the page, two of them hidden, so nothing you filled in is lost. */
  const part = (n: number) => ({
    "data-part": n,
    hidden: step !== n,
    className: cn(
      "space-y-5",
      moved !== 0 &&
        "duration-300 animate-in fade-in-0 [animation-timing-function:cubic-bezier(0.23,1,0.32,1)] motion-reduce:animate-none",
      moved > 0 && "slide-in-from-right-7",
      moved < 0 && "slide-in-from-left-7"
    ),
  });

  const ready = !loading && user !== null;

  return (
    <AuthLayout
      cardName={formData.businessName}
      exit={
        <Button type="button" variant="outline" onClick={handleCancel} disabled={submitting} className="h-10 rounded-full px-5 text-[0.9375rem] shadow-none md:h-10">
          Cancel
        </Button>
      }
    >
      {ready ? (
        <>
          <StepBar steps={STEPS} now={step} onOpen={openStep} disabled={submitting} />
          {error && <AuthMessage tone="error">{error}</AuthMessage>}
          <FormContainer title={STEPS[step - 1].title} subtitle={STEPS[step - 1].text}>
            <form ref={form} noValidate onSubmit={handleSubmit}>
              <div {...part(1)}>
                <SelectField
                  label="Type of business"
                  name="businessType"
                  options={[...BUSINESS_TYPES]}
                  value={formData.businessType}
                  onChange={handleChange}
                  error={fieldErrors.businessType}
                />

                <LocationInput
                  value={formData.location}
                  onChange={handleLocationChange}
                  onMapClick={handleMapClick}
                  error={fieldErrors.location}
                />

                <InputField
                  label="A few words about it (optional)"
                  name="description"
                  type="text"
                  value={formData.description}
                  onChange={handleChange}
                />
              </div>

              <div {...part(2)}>
                <OpeningDaysSelector
                  selectedDays={formData.openingDays}
                  onChange={handleDaySelection}
                  onPresetSelect={handlePresetDays}
                  error={fieldErrors.openingDays}
                />

                <div className="grid gap-x-3 gap-y-5 min-[360px]:grid-cols-2">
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
              </div>

              <div {...part(3)}>
                <fieldset>
                  <legend className={labelClass}>Cover photo and logo</legend>
                  {/* The logo hangs over the lower edge of the cover. */}
                  <div className="pb-12">
                    <ImageUploader
                      compact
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
              </div>

              <StepButtons
                label={step < STEPS.length ? "Next" : "Finish"}
                last={step === STEPS.length}
                busy={submitting && "Saving…"}
                onBack={step > 1 ? () => openStep(step - 1) : undefined}
              />
            </form>
          </FormContainer>
        </>
      ) : !loading && error ? (
        <FormContainer title="Please sign in again" subtitle={error}>
          <Button onClick={() => router.push("/login")} className={submitClass}>
            Go to sign in
          </Button>
        </FormContainer>
      ) : (
        <div role="status" className="grid min-h-96 place-items-center">
          <span className="size-8 animate-spin rounded-full border-2 border-copper-200 border-t-copper-700" />
          <span className="sr-only">Loading</span>
        </div>
      )}
    </AuthLayout>
  );
}
