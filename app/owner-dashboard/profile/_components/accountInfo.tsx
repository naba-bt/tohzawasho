"use client";

import { useState, useEffect } from "react";
import { Clock, Phone, Store } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import { Skeleton } from "@/components/ui/skeleton";
import { SaveState, SettingsGroup, SettingsSection } from "../../settings/settings-ui";
import {
  LocationField,
  OpeningDaysField,
  OpeningHoursField,
  SelectBox,
  TextAreaField,
  TextField,
} from "./profile-fields";
import {
  getProfileData,
  updateProfileData,
  ProfileData,
} from "@/lib/actions/profile/actions";
import toast from "react-hot-toast";

const DAY_ABBREVIATIONS: { [key: string]: string } = {
  monday: "Mon",
  tuesday: "Tue",
  wednesday: "Wed",
  thursday: "Thu",
  friday: "Fri",
  saturday: "Sat",
  sunday: "Sun",
};

const EMPTY_FORM = {
  email: "",
  phoneNumber: "",
  openingDays: [] as string[],
  openingTime: "09:00 AM",
  closingTime: "08:00 PM",
  businessType: "",
  location: "",
  description: "",
};

// The time selects offer "09:00 AM"-style half-hour times. The database can hand back "09:00:00" or
// "21:30" instead; show those as the matching option so the select does not fall back to its first one
// (and so saving without touching them does not move the hours to 12:00 AM).
function toTimeOption(raw: string | undefined, fallback: string): string {
  const match = raw?.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i);
  if (!match) return fallback;
  let hour = Number(match[1]);
  const minute = Number(match[2]) < 30 ? "00" : "30";
  let period = match[3]?.toUpperCase();
  if (!period) {
    period = hour >= 12 ? "PM" : "AM";
    hour = hour % 12 || 12;
  }
  if (hour < 1 || hour > 12) return fallback;
  return `${String(hour).padStart(2, "0")}:${minute} ${period}`;
}

function profileToForm(data: ProfileData): typeof EMPTY_FORM {
  // Convert business hours to opening days format
  const openingDays = data.business_hours
    .filter((hour) => !hour.is_closed)
    .map((hour) => DAY_ABBREVIATIONS[hour.day_of_week] || hour.day_of_week);

  // Get opening and closing times (assuming same for all days)
  const firstHour = data.business_hours[0];

  return {
    email: data.email,
    phoneNumber: data.phone_number,
    openingDays,
    openingTime: toTimeOption(firstHour?.opening_time, "09:00 AM"),
    closingTime: toTimeOption(firstHour?.closing_time, "08:00 PM"),
    businessType: data.business_type,
    location: data.location,
    description: data.description,
  };
}

export default function AccountInfo({
  initialData,
}: {
  /** Loaded on the server; null makes the form fetch it itself. */
  initialData: ProfileData | null;
}) {
  const [formData, setFormData] = useState(
    initialData ? profileToForm(initialData) : EMPTY_FORM,
  );

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(initialData === null);
  const [saving, setSaving] = useState(false);
  const [originalData, setOriginalData] = useState<ProfileData | null>(
    initialData,
  );

  // Load profile data on mount, unless the server already supplied it
  useEffect(() => {
    if (initialData) return;
    async function loadProfileData() {
      try {
        setLoading(true);
        const result = await getProfileData();

        if (result.success && result.data) {
          setOriginalData(result.data);
          setFormData(profileToForm(result.data));
        } else {
          toast.error(result.error || "Failed to load profile data");
        }
      } catch (error) {
        console.error("Error loading profile:", error);
        toast.error("Failed to load profile data");
      } finally {
        setLoading(false);
      }
    }

    loadProfileData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // One setter for every field; typing clears that field's error.
  const setField = (name: keyof typeof EMPTY_FORM, value: string) => {
    setFormData((prev) => ({ ...prev, [name]: value }));
    if (errors[name]) {
      setErrors((prev) => ({ ...prev, [name]: "" }));
    }
  };

  const handleDaySelection = (day: string) => {
    setFormData((prev) => ({
      ...prev,
      openingDays: prev.openingDays.includes(day)
        ? prev.openingDays.filter((d) => d !== day)
        : [...prev.openingDays, day],
    }));
  };

  const handlePresetDays = (preset: "all" | "weekdays" | "weekends") => {
    if (preset === "all") {
      setFormData((prev) => ({
        ...prev,
        openingDays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
      }));
    } else if (preset === "weekdays") {
      setFormData((prev) => ({
        ...prev,
        openingDays: ["Mon", "Tue", "Wed", "Thu", "Fri"],
      }));
    } else if (preset === "weekends") {
      setFormData((prev) => ({
        ...prev,
        openingDays: ["Sat", "Sun"],
      }));
    }
  };

  const validateForm = () => {
    const newErrors: Record<string, string> = {};

    if (!formData.email.trim()) {
      newErrors.email = "Email is required";
    } else if (!/^\S+@\S+\.\S+$/.test(formData.email)) {
      newErrors.email = "Invalid email format";
    }

    if (!formData.phoneNumber.trim()) {
      newErrors.phoneNumber = "Phone number is required";
    }

    if (!formData.businessType) {
      newErrors.businessType = "Choose a business type";
    }

    if (!formData.location.trim()) {
      newErrors.location = "Location is required";
    }

    if (formData.openingDays.length === 0) {
      newErrors.openingDays = "Choose at least one opening day";
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!validateForm()) {
      return;
    }

    try {
      setSaving(true);

      const updateData = {
        email:
          formData.email !== originalData?.email ? formData.email : undefined,
        phoneNumber:
          formData.phoneNumber !== originalData?.phone_number
            ? formData.phoneNumber
            : undefined,
        businessType:
          formData.businessType !== originalData?.business_type
            ? formData.businessType
            : undefined,
        location:
          formData.location !== originalData?.location
            ? formData.location
            : undefined,
        description:
          formData.description !== originalData?.description
            ? formData.description
            : undefined,
        openingDays: formData.openingDays,
        openingTime: formData.openingTime,
        closingTime: formData.closingTime,
      };

      const result = await updateProfileData(updateData);

      if (result.success) {
        toast.success("Profile saved");
        // Reload data to get updated values
        const refreshResult = await getProfileData();
        if (refreshResult.success && refreshResult.data) {
          setOriginalData(refreshResult.data);
        }
      } else {
        toast.error(result.error || "Failed to update profile");
      }
    } catch (error) {
      console.error("Error updating profile:", error);
      toast.error("An unexpected error occurred");
    } finally {
      setSaving(false);
    }
  };

  // Anything different from what is saved? The save bar says so, and Save waits until there is.
  const saved = originalData ? profileToForm(originalData) : EMPTY_FORM;
  const isDirty =
    (Object.keys(EMPTY_FORM) as Array<keyof typeof EMPTY_FORM>).some((key) =>
      key === "openingDays"
        ? [...formData.openingDays].sort().join() !== [...saved.openingDays].sort().join()
        : formData[key] !== saved[key],
    );

  const handleCancel = () => {
    if (originalData) {
      setFormData(profileToForm(originalData));
    }
    setErrors({});
  };

  const businessTypeOptions = [
    { value: "restaurant", label: "Restaurant" },
    { value: "cafe", label: "Café" },
    { value: "bakery", label: "Bakery" },
    { value: "food_truck", label: "Food truck" },
    { value: "bar", label: "Bar" },
    { value: "other", label: "Other" },
  ];

  if (loading) {
    return <AccountInfoSkeleton />;
  }

  return (
    <div>
      <form id="profile-form" onSubmit={handleSubmit} noValidate>
        <SettingsGroup label="Details" index={1}>
          <SettingsSection
            icon={Store}
            title="About"
            description="What kind of place you run, and a few words for guests."
          >
            <div className="max-w-2xl space-y-5">
              <SelectBox
                label="Business type"
                value={formData.businessType}
                onValueChange={(v) => setField("businessType", v)}
                options={businessTypeOptions}
                placeholder="Choose a business type"
                error={errors.businessType}
              />
              <TextAreaField
                label="Description"
                placeholder="Tell guests about your restaurant"
                value={formData.description}
                onValueChange={(v) => setField("description", v)}
              />
            </div>
          </SettingsSection>

          <SettingsSection
            icon={Phone}
            title="Contact"
            description="How guests and our team can reach you, and where to find you."
          >
            <div className="max-w-2xl space-y-5">
              <div className="grid gap-5 sm:grid-cols-2">
                <TextField
                  type="email"
                  label="Email"
                  placeholder="Your business email"
                  autoComplete="email"
                  value={formData.email}
                  onValueChange={(v) => setField("email", v)}
                  error={errors.email}
                />
                <TextField
                  type="tel"
                  label="Phone number"
                  placeholder="+975-17-xxx-xxx"
                  autoComplete="tel"
                  value={formData.phoneNumber}
                  onValueChange={(v) => setField("phoneNumber", v)}
                  error={errors.phoneNumber}
                />
              </div>
              <LocationField
                value={formData.location}
                onValueChange={(v) => setField("location", v)}
                error={errors.location}
              />
            </div>
          </SettingsSection>

          <SettingsSection
            icon={Clock}
            title="Opening hours"
            description="The days you are open and your opening and closing times. Guests see these on your menu."
          >
            <div className="max-w-2xl space-y-5">
              <OpeningDaysField
                selected={formData.openingDays}
                onToggle={handleDaySelection}
                onPreset={handlePresetDays}
                error={errors.openingDays}
              />
              <OpeningHoursField
                opens={formData.openingTime}
                closes={formData.closingTime}
                onOpensChange={(v) => setField("openingTime", v)}
                onClosesChange={(v) => setField("closingTime", v)}
              />
            </div>
          </SettingsSection>
        </SettingsGroup>
      </form>

      {/* One save bar for the three sections above. It stays at the bottom of the screen while the form is on it. */}
      <div className="sticky bottom-0 z-10 -mx-4 border-t bg-background/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SaveState dirty={isDirty} />
          <div className="flex items-center gap-2">
            <Button variant="outline" type="button" onClick={handleCancel} disabled={saving || !isDirty}>
              Discard changes
            </Button>
            <Button type="submit" form="profile-form" disabled={saving || !isDirty}>
              {saving ? "Saving..." : "Save profile"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

// Same shape as the form: three sections, each with a title on the left and its fields on the right.
export function AccountInfoSkeleton() {
  return (
    <div aria-busy="true" className="divide-y divide-border/70 border-t border-border/70">
      <span className="sr-only">Loading profile</span>
      {[0, 1, 2].map((i) => (
        <div key={i} className="grid gap-4 py-7 md:grid-cols-[14rem_minmax(0,1fr)] md:gap-10 xl:grid-cols-[18rem_minmax(0,1fr)] xl:gap-14">
          <div className="space-y-3">
            <Skeleton className="h-9 w-40" />
            <Skeleton className="h-12 w-full max-w-xs" />
          </div>
          <div className="space-y-4 rounded-2xl border bg-card p-5 sm:p-6">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-11 w-full" />
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-11 w-full" />
          </div>
        </div>
      ))}
    </div>
  );
}
