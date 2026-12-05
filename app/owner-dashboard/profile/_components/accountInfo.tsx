"use client";

import { useState, useEffect, useRef, type ComponentType, type ReactNode, type RefObject } from "react";
import { Clock, Mail, MapPin, Phone, Store } from "lucide-react";
import { cn } from "@/lib/utils";
import { businessTypeOptions, normaliseBusinessType } from "@/lib/business-types";
import { Button } from "@/components/ui/shadcn-button";
import { Skeleton } from "@/components/ui/skeleton";
import { SaveState } from "../../settings/settings-ui";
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
    businessType: normaliseBusinessType(data.business_type),
    location: data.location,
    description: data.description,
  };
}

export default function AccountInfo({
  initialData,
  businessName,
  photos,
}: {
  /** Loaded on the server; null makes the form fetch it itself. */
  initialData: ProfileData | null;
  businessName: string;
  /** The logo and cover uploader, shown at the top of the guest preview. */
  photos: ReactNode;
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

  // Hooks before the early return below: React needs the same hooks, in the same order, on every render.
  const previewRef = useRef<HTMLElement>(null);
  useFitToScreen(previewRef, !loading);

  const businessTypeChoices = businessTypeOptions(formData.businessType);
  if (loading) {
    return <AccountInfoSkeleton />;
  }

  const typeLabel = businessTypeChoices.find((o) => o.value === formData.businessType)?.label;

  return (
    <div>
      <form id="profile-form" onSubmit={handleSubmit} noValidate>
        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_26rem]">
          {/* How guests see the place: the photos, and the details as they are typed. Phone-wide (26rem, the width of a
              large phone), so text wraps as it will on a guest's phone, and the form beside it still has room. Beside
              the form it runs from where it starts to the bottom of the screen (or the form's end, if that comes first), its note at the bottom, so it is
              never cut off, and stays in view while the form scrolls. On a short screen (a laptop) its photo and text are
              smaller so it still fits; on the shortest it scrolls itself. It
              comes first in the page (on top on a phone or tablet, where adding photos is the first thing to do) and sits on
              the right beside the form, which is the main job. */}
          <aside ref={previewRef} className="flex flex-col rounded-2xl border bg-card p-4 shadow-[0_1px_2px_rgba(60,40,20,0.05)] xl:sticky xl:top-4 xl:order-2 xl:self-stretch xl:overflow-y-auto">
            <p className="mb-3 text-xs font-medium uppercase tracking-wide text-muted-foreground xl:[@media(max-height:860px)]:mb-2">How guests see you</p>
            {/* The logo hangs 2.5rem below the cover, so the name starts below it */}
            <div className="pb-10">{photos}</div>
            <div className="mt-3 flex-1">
              <h2 className="text-lg font-bold tracking-tight xl:[@media(max-height:860px)]:text-base">{businessName}</h2>
              {typeLabel && <p className="mt-0.5 text-sm text-muted-foreground">{typeLabel}</p>}
              {formData.description.trim() && (
                <p className="mt-3 line-clamp-4 text-sm leading-relaxed text-muted-foreground xl:[@media(max-height:860px)]:mt-2 xl:[@media(max-height:860px)]:line-clamp-2">
                  {formData.description.trim()}
                </p>
              )}
              <dl className="mt-4 space-y-2.5 border-t pt-4 text-sm xl:[@media(max-height:860px)]:mt-3 xl:[@media(max-height:860px)]:space-y-2 xl:[@media(max-height:860px)]:pt-3">
                <PreviewRow icon={MapPin} label="Location" value={formData.location} />
                <PreviewRow
                  icon={Clock}
                  label="Opening hours"
                  value={
                    formData.openingDays.length > 0
                      ? `${summariseDays(formData.openingDays)}, ${formData.openingTime} to ${formData.closingTime}`
                      : ""
                  }
                />
                <PreviewRow icon={Phone} label="Phone" value={formData.phoneNumber} />
                <PreviewRow icon={Mail} label="Email" value={formData.email} />
              </dl>
            </div>
            <p className="mt-4 rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground xl:[@media(max-height:700px)]:hidden">
              A new photo is saved as soon as you choose it. The other details are saved with Save profile.
            </p>
          </aside>

          <div className="grid gap-6 min-[1700px]:grid-cols-2">
            <ProfileCard icon={Store} title="About" description="What kind of place you run, and a few words for guests.">
              <div className="space-y-5">
                <SelectBox
                  label="Business type"
                  value={formData.businessType}
                  onValueChange={(v) => setField("businessType", v)}
                  options={businessTypeChoices}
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
            </ProfileCard>

            <ProfileCard
              icon={Phone}
              title="Contact"
              description="How guests and our team can reach you, and where to find you."
            >
              <div className="space-y-5">
                <div className="grid gap-5 sm:grid-cols-2 min-[1700px]:grid-cols-1">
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
            </ProfileCard>

            <ProfileCard
              icon={Clock}
              title="Opening hours"
              description="The days you are open and your opening and closing times. Guests see these on your menu."
              className="min-[1700px]:col-span-2"
            >
              <div className="space-y-6">
                <OpeningDaysField
                  selected={formData.openingDays}
                  onToggle={handleDaySelection}
                  onPreset={handlePresetDays}
                  error={errors.openingDays}
                />
                <div>
                  <OpeningHoursField
                    opens={formData.openingTime}
                    closes={formData.closingTime}
                    onOpensChange={(v) => setField("openingTime", v)}
                    onClosesChange={(v) => setField("closingTime", v)}
                  />
                </div>
              </div>
            </ProfileCard>
          </div>
        </div>
      </form>

      {/* One save bar for the form above, only while there is something to save (and while it saves). It slides up at
          the bottom of the screen on the first change and goes once saved or discarded; "Profile saved" confirms it. */}
      {(isDirty || saving) && (
      <div className="sticky bottom-0 z-10 -mx-4 mt-6 border-t bg-background/95 px-4 py-3 backdrop-blur animate-in fade-in slide-in-from-bottom-2 duration-200 motion-reduce:animate-none sm:-mx-6 sm:px-6">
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
      )}
    </div>
  );
}

// A form card: its title and what it is for across the top, the fields below, so the fields get the whole width.
function ProfileCard({
  icon: Icon,
  title,
  description,
  className,
  children,
}: {
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  title: string;
  description: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn("rounded-2xl border bg-card p-5 shadow-[0_1px_2px_rgba(60,40,20,0.05)] sm:p-6", className)}>
      <header className="mb-5 flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary-ink">
          <Icon className="size-[1.125rem]" strokeWidth={1.75} />
        </span>
        <div>
          <h3 className="text-base font-semibold tracking-tight">{title}</h3>
          <p className="mt-0.5 text-sm leading-relaxed text-muted-foreground text-pretty">{description}</p>
        </div>
      </header>
      {children}
    </section>
  );
}

// One line of the guest preview. Empty values show a quiet "Not set" so the owner sees what guests are missing.
function PreviewRow({
  icon: Icon,
  label,
  value,
}: {
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  label: string;
  value: string;
}) {
  const filled = value.trim() !== "";
  return (
    <div className="flex items-start gap-3">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
      <div className="min-w-0">
        <dt className="sr-only">{label}</dt>
        <dd className={cn("break-words", !filled && "text-muted-foreground/70")}>{filled ? value : `${label} not set`}</dd>
      </div>
    </div>
  );
}

const DAY_ORDER = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// "Every day", "Mon to Fri", or the days listed.
function summariseDays(selected: string[]): string {
  const days = DAY_ORDER.filter((d) => selected.includes(d));
  if (days.length === 7) return "Every day";
  const first = DAY_ORDER.indexOf(days[0]);
  const run = days.length > 2 && days.every((d, i) => DAY_ORDER.indexOf(d) === first + i);
  return run ? `${days[0]} to ${days[days.length - 1]}` : days.join(", ");
}

// Same shape as the form: the guest preview on the left (cover photo with the logo hanging off it, name, details), the
// form cards on the right (About, Contact, Opening hours) and the save bar, so nothing moves when the details arrive.
function CardSkeleton({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn("rounded-2xl border bg-card p-5 sm:p-6", className)}>
      <div className="mb-5 flex items-start gap-3">
        <Skeleton className="size-9 shrink-0 rounded-xl" />
        <div className="w-full space-y-2 pt-0.5">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-3.5 w-full max-w-[22rem]" />
        </div>
      </div>
      {children}
    </div>
  );
}

function FieldSkeleton({ tall = false }: { tall?: boolean }) {
  return (
    <div className="space-y-2">
      <Skeleton className="h-4 w-24" />
      <Skeleton className={cn("w-full rounded-lg", tall ? "h-[6.5rem]" : "h-11 md:h-9")} />
    </div>
  );
}

export function AccountInfoSkeleton() {
  return (
    <div aria-busy="true">
      <span className="sr-only" role="status">
        Loading profile
      </span>
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_26rem]">
        <div className="rounded-2xl border bg-card p-4 xl:order-2 xl:self-stretch">
          <Skeleton className="mb-3 h-3 w-32" />
          <div className="relative pb-10">
            <Skeleton className="aspect-[16/9] w-full rounded-xl" />
            <div className="absolute bottom-0 left-5 size-20 rounded-full bg-card p-1">
              <Skeleton className="size-full rounded-full" />
            </div>
          </div>
          <div className="mt-3 space-y-2">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-4 w-16" />
            <Skeleton className="!mt-4 h-4 w-56 max-w-full" />
          </div>
          <div className="mt-4 space-y-3 border-t pt-4">
            {["w-24", "w-52", "w-20", "w-44"].map((w) => (
              <div key={w} className="flex items-center gap-3">
                <Skeleton className="size-4 shrink-0 rounded" />
                <Skeleton className={cn("h-4 max-w-full", w)} />
              </div>
            ))}
          </div>
          <Skeleton className="mt-4 h-12 w-full rounded-lg" />
        </div>

        <div className="grid gap-6 min-[1700px]:grid-cols-2">
          <CardSkeleton>
            <div className="space-y-5">
              <FieldSkeleton />
              <FieldSkeleton tall />
            </div>
          </CardSkeleton>
          <CardSkeleton>
            <div className="space-y-5">
              <div className="grid gap-5 sm:grid-cols-2 min-[1700px]:grid-cols-1">
                <FieldSkeleton />
                <FieldSkeleton />
              </div>
              <FieldSkeleton />
            </div>
          </CardSkeleton>
          <CardSkeleton className="min-[1700px]:col-span-2">
            <div className="flex flex-wrap gap-2">
              {Array.from({ length: 7 }, (_, i) => (
                <Skeleton key={i} className="h-11 w-14 rounded-full md:h-9" />
              ))}
            </div>
          </CardSkeleton>
        </div>
      </div>
    </div>
  );
}

// The preview's tallest: from where it starts on the page to the bottom of the screen, so it is never cut off at the
// bottom while the page is at its top. From 1280px only (below that it sits above the form at its own height). It is
// measured again when the window or anything above it changes size.
// `ready`: the preview is on the screen (not the loading skeleton), so the ref has its element.
function useFitToScreen(ref: RefObject<HTMLElement | null>, ready: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!ready || !el) return;
    const wide = window.matchMedia("(min-width: 1280px)");
    const fit = () => {
      if (!wide.matches) {
        el.style.maxHeight = "";
        return;
      }
      const from = el.parentElement ?? el;
      const top = from.getBoundingClientRect().top + window.scrollY;
      el.style.maxHeight = `${Math.max(320, Math.round(window.innerHeight - top - 16))}px`;
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(document.body);
    window.addEventListener("resize", fit);
    wide.addEventListener("change", fit);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", fit);
      wide.removeEventListener("change", fit);
      el.style.maxHeight = "";
    };
  }, [ref, ready]);
}
