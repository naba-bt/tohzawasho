"use client";

// The form controls of the Profile page. Each one has a visible label tied to its control (htmlFor/id),
// reports its error with aria-invalid / aria-describedby, and is at least 44px tall. They are controlled
// (the value comes from the form state), so Cancel really puts the saved values back.

import { useId, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { useState } from "react";
import { ChevronDown, LocateFixed } from "lucide-react";
import { cn } from "@/lib/utils";

const LeafletMapModal = dynamic(
  () => import("@/components/map-modal/LeafletMapModal"),
  { ssr: false },
);

const CONTROL =
  "w-full min-h-11 rounded-lg border bg-background px-4 py-3 text-text placeholder:text-text/50 focus-visible:outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring";

function controlBorder(error?: string) {
  return error ? "border-red-500" : "border-text/40";
}

function Label({ htmlFor, children }: { htmlFor: string; children: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="mb-2 block text-sm font-medium text-text">
      {children}
    </label>
  );
}

function FieldError({ id, error }: { id: string; error?: string }) {
  if (!error) return null;
  return (
    <p id={id} role="alert" className="mt-1 text-sm text-red-600">
      {error}
    </p>
  );
}

export function TextField({
  label,
  type = "text",
  value,
  onValueChange,
  placeholder,
  error,
  autoComplete,
}: {
  label: string;
  type?: string;
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  error?: string;
  autoComplete?: string;
}) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <input
        id={id}
        type={type}
        value={value}
        placeholder={placeholder}
        autoComplete={autoComplete}
        onChange={(e) => onValueChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        className={cn(CONTROL, controlBorder(error))}
      />
      <FieldError id={errorId} error={error} />
    </div>
  );
}

export function TextAreaField({
  label,
  value,
  onValueChange,
  placeholder,
}: {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
}) {
  const id = useId();
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <textarea
        id={id}
        value={value}
        rows={4}
        placeholder={placeholder}
        onChange={(e) => onValueChange(e.target.value)}
        className={cn(CONTROL, "resize-none border-text/40")}
      />
    </div>
  );
}

export function SelectBox({
  label,
  value,
  onValueChange,
  options,
  placeholder,
  error,
}: {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  options: { value: string; label: string }[];
  placeholder?: string;
  error?: string;
}) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <select
          id={id}
          value={value}
          onChange={(e) => onValueChange(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className={cn(CONTROL, "appearance-none pr-10", controlBorder(error))}
        >
          {placeholder && (
            <option value="" disabled>
              {placeholder}
            </option>
          )}
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <ChevronDown
          aria-hidden
          className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500"
        />
      </div>
      <FieldError id={errorId} error={error} />
    </div>
  );
}

// 12:00 AM, 12:30 AM, 01:00 AM ... 11:30 PM: the same 30-minute steps and format that are stored.
const TIME_OPTIONS = (() => {
  const hours = ["12", "01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11"];
  const options: string[] = [];
  for (const period of ["AM", "PM"]) {
    for (const hour of hours) {
      for (const minute of ["00", "30"]) options.push(`${hour}:${minute} ${period}`);
    }
  }
  return options;
})();

// "Opens" and "Closes", each a select of the half-hour times, grouped under one legend.
export function OpeningHoursField({
  opens,
  closes,
  onOpensChange,
  onClosesChange,
}: {
  opens: string;
  closes: string;
  onOpensChange: (value: string) => void;
  onClosesChange: (value: string) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-2 block text-sm font-medium text-text">Opening hours</legend>
      <div className="grid grid-cols-2 gap-4">
        <SelectBox
          label="Opens"
          value={opens}
          onValueChange={onOpensChange}
          options={TIME_OPTIONS.map((t) => ({ value: t, label: t }))}
        />
        <SelectBox
          label="Closes"
          value={closes}
          onValueChange={onClosesChange}
          options={TIME_OPTIONS.map((t) => ({ value: t, label: t }))}
        />
      </div>
    </fieldset>
  );
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const WEEKENDS = ["Sat", "Sun"];

function sameDays(selected: string[], days: string[]) {
  return selected.length === days.length && days.every((d) => selected.includes(d));
}

export function OpeningDaysField({
  selected,
  onToggle,
  onPreset,
  error,
}: {
  selected: string[];
  onToggle: (day: string) => void;
  onPreset: (preset: "all" | "weekdays" | "weekends") => void;
  error?: string;
}) {
  const id = useId();
  const errorId = `${id}-error`;
  const chip = (active: boolean) =>
    cn(
      "min-h-11 rounded-full border px-4 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
      active
        ? "border-primary bg-primary/10 font-medium text-primary-ink"
        : "border-gray-300 bg-background text-gray-700 hover:bg-gray-50",
    );
  return (
    <fieldset aria-describedby={error ? errorId : undefined}>
      <legend className="mb-2 block text-sm font-medium text-text">Opening days</legend>
      <div className="mb-3 flex flex-wrap gap-2">
        <button
          type="button"
          className={chip(sameDays(selected, DAYS))}
          aria-pressed={sameDays(selected, DAYS)}
          onClick={() => onPreset("all")}
        >
          Every day
        </button>
        <button
          type="button"
          className={chip(sameDays(selected, WEEKDAYS))}
          aria-pressed={sameDays(selected, WEEKDAYS)}
          onClick={() => onPreset("weekdays")}
        >
          Weekdays
        </button>
        <button
          type="button"
          className={chip(sameDays(selected, WEEKENDS))}
          aria-pressed={sameDays(selected, WEEKENDS)}
          onClick={() => onPreset("weekends")}
        >
          Weekends
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        {DAYS.map((day) => (
          <button
            key={day}
            type="button"
            className={chip(selected.includes(day))}
            aria-pressed={selected.includes(day)}
            onClick={() => onToggle(day)}
          >
            {day}
          </button>
        ))}
      </div>
      <FieldError id={errorId} error={error} />
    </fieldset>
  );
}

export function LocationField({
  value,
  onValueChange,
  error,
}: {
  value: string;
  onValueChange: (value: string) => void;
  error?: string;
}) {
  const id = useId();
  const errorId = `${id}-error`;
  const [isMapOpen, setIsMapOpen] = useState(false);
  return (
    <div>
      <Label htmlFor={id}>Location</Label>
      <div
        className={cn(
          "flex items-center rounded-lg border bg-background focus-within:border-primary focus-within:ring-2 focus-within:ring-ring",
          controlBorder(error),
        )}
      >
        <input
          id={id}
          type="text"
          value={value}
          placeholder="Ex: Below Changangkha Lhakhang"
          onChange={(e) => onValueChange(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className="min-h-11 w-full bg-transparent px-4 py-3 text-text placeholder:text-text/50 focus:outline-none"
        />
        <button
          type="button"
          onClick={() => setIsMapOpen(true)}
          aria-label="Use my current location"
          title="Use my current location"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-primary-ink hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <LocateFixed className="h-5 w-5" />
        </button>
      </div>
      <FieldError id={errorId} error={error} />
      {isMapOpen && (
        <LeafletMapModal
          isOpen={isMapOpen}
          onClose={() => setIsMapOpen(false)}
          onLocationSelect={(location: { address: string }) =>
            onValueChange(location.address)
          }
          initialAddress={value}
        />
      )}
    </div>
  );
}
