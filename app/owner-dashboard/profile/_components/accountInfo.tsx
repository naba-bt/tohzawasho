"use client";

import { useState, useEffect } from "react";
import { Button } from "@/components/ui/shadcn-button";
import { Skeleton } from "@/components/ui/skeleton";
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
    <div className="rounded-xl border bg-background p-4 shadow-sm sm:p-6">
      <form onSubmit={handleSubmit} className="space-y-6" noValidate>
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
        <SelectBox
          label="Business type"
          value={formData.businessType}
          onValueChange={(v) => setField("businessType", v)}
          options={businessTypeOptions}
          placeholder="Choose a business type"
          error={errors.businessType}
        />
        <LocationField
          value={formData.location}
          onValueChange={(v) => setField("location", v)}
          error={errors.location}
        />
        <TextAreaField
          label="Description"
          placeholder="Tell guests about your restaurant"
          value={formData.description}
          onValueChange={(v) => setField("description", v)}
        />
        <div className="flex justify-between gap-3 pt-2">
          <Button
            variant="outline"
            type="button"
            onClick={handleCancel}
            disabled={saving}
          >
            Discard changes
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Saving..." : "Save profile"}
          </Button>
        </div>
      </form>
    </div>
  );
}

// Same shape as the form: seven labelled fields and the two buttons.
export function AccountInfoSkeleton() {
  return (
    <div
      aria-busy="true"
      className="space-y-6 rounded-xl border bg-background p-4 shadow-sm sm:p-6"
    >
      <span className="sr-only">Loading profile</span>
      {[0, 1, 2, 3, 4].map((i) => (
        <div key={i} className="space-y-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-11 w-full" />
        </div>
      ))}
      <div className="space-y-2">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-24 w-full" />
      </div>
      <div className="flex justify-between">
        <Skeleton className="h-11 w-32" />
        <Skeleton className="h-11 w-28" />
      </div>
    </div>
  );
}
