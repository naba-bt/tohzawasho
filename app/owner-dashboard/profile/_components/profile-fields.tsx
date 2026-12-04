"use client";

// The form controls of the Profile page. Each one has a visible label tied to its control (htmlFor/id),
// reports its error with aria-invalid / aria-describedby, and is at least 44px tall. They are controlled
// (the value comes from the form state), so Cancel really puts the saved values back.

import { useId, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { useState } from "react";
import { ChevronDown, MapPin } from "lucide-react";
import { cn } from "@/lib/utils";

const LeafletMapModal = dynamic(
  () => import("@/components/map-modal/LeafletMapModal"),
  { ssr: false },
);

// 44px tall with 16px text on a phone (an iPhone zooms in on anything smaller while typing); from 768px the same 36px,
// 14px fields as the rest of the owner pages (Settings), so the profile form does not look a size up from everything else.
const CONTROL =
  "w-full min-h-11 rounded-lg border bg-background px-4 py-2.5 text-base text-text placeholder:text-text/50 md:min-h-9 md:px-3 md:py-1.5 md:text-sm focus-visible:outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring";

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

// Minutes after midnight for "09:30 PM".
function minutesOf(time: string) {
  const m = time.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!m) return null;
  const hour = (Number(m[1]) % 12) + (m[3].toUpperCase() === "PM" ? 12 : 0);
  return hour * 60 + Number(m[2]);
}

// "12 hours a day", "8½ hours a day"; a place open past midnight counts on into the next day.
function openFor(opens: string, closes: string) {
  const from = minutesOf(opens);
  const to = minutesOf(closes);
  if (from === null || to === null) return null;
  const minutes = (to - from + 24 * 60) % (24 * 60);
  if (minutes === 0) return { same: true as const };
  const hours = Math.floor(minutes / 60);
  const half = minutes % 60 >= 30 ? "½" : "";
  return { same: false as const, text: `${hours}${half} hour${hours === 1 && !half ? "" : "s"} a day`, late: to < from };
}

// "Opens [time] to [time]" on one line, each a select of the half-hour times (each keeps its own label for a screen
// reader), and how long that is beside them. Opening and closing at the same time is said out loud: it is almost
// always a slip.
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
  const id = useId();
  const span = openFor(opens, closes);
  const times = TIME_OPTIONS.map((t) => ({ value: t, label: t }));
  const timeSelect = (label: string, value: string, onChange: (value: string) => void, key: string) => (
    <div className="relative w-full sm:w-40">
      <label htmlFor={`${id}-${key}`} className="sr-only">
        {label}
      </label>
      <select
        id={`${id}-${key}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn(CONTROL, "appearance-none pr-10 tabular-nums", controlBorder())}
      >
        {times.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown aria-hidden className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
    </div>
  );
  return (
    <fieldset aria-describedby={`${id}-span`}>
      <legend className="mb-2 block text-sm font-medium text-text">Daily hours</legend>
      {/* On a phone the two times share one row ("[time] to [time]"); from 640px "Opens" leads the line. */}
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 sm:flex sm:flex-wrap sm:gap-x-3">
        <span className="hidden text-sm text-muted-foreground sm:inline" aria-hidden>
          Opens
        </span>
        {timeSelect("Opens", opens, onOpensChange, "opens")}
        <span className="text-sm text-muted-foreground" aria-hidden>
          to
        </span>
        {timeSelect("Closes", closes, onClosesChange, "closes")}
        {span && (
          <span
            id={`${id}-span`}
            className={cn("col-span-3 text-sm", span.same ? "font-medium text-status-pay-ink" : "text-muted-foreground")}
          >
            {span.same ? "Opens and closes at the same time" : span.late ? `${span.text}, past midnight` : span.text}
          </span>
        )}
      </div>
    </fieldset>
  );
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const WEEKENDS = ["Sat", "Sun"];
const DAY_NAMES: Record<string, string> = {
  Mon: "Monday",
  Tue: "Tuesday",
  Wed: "Wednesday",
  Thu: "Thursday",
  Fri: "Friday",
  Sat: "Saturday",
  Sun: "Sunday",
};

function sameDays(selected: string[], days: string[]) {
  return selected.length === days.length && days.every((d) => selected.includes(d));
}

// The week as one row of seven equal buttons: an open day is filled copper, a closed one white, so the week reads at a
// glance. The quick choices (Every day, Weekdays, Weekends) are small links beside the label, so they are not mistaken
// for days. Under the row, which days are closed, said in words.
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
  const closed = DAYS.filter((d) => !selected.includes(d));
  const presets: { key: "all" | "weekdays" | "weekends"; label: string; days: string[] }[] = [
    { key: "all", label: "Every day", days: DAYS },
    { key: "weekdays", label: "Weekdays", days: WEEKDAYS },
    { key: "weekends", label: "Weekends", days: WEEKENDS },
  ];
  return (
    <fieldset aria-describedby={cn(`${id}-closed`, error && errorId)}>
      {/* The legend stays the fieldset's first child (so it names the group), floated left with the
          quick choices on its right from 640px (on a phone they sit under it). */}
      <legend className="mb-1 text-sm font-medium text-text sm:float-left sm:mb-2 md:leading-9">Opening days</legend>
      <div className="-ml-1 mb-2 flex sm:ml-0 sm:max-w-xl sm:justify-end">
        <div className="flex items-center gap-1 text-sm">
          {presets.map(({ key, label, days }, i) => {
            const on = sameDays(selected, days);
            return (
              <span key={key} className="flex items-center gap-1">
                {i > 0 && (
                  <span aria-hidden className="text-muted-foreground/60">
                    ·
                  </span>
                )}
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => onPreset(key)}
                  className={cn(
                    "min-h-11 whitespace-nowrap rounded px-1 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-0",
                    on ? "font-medium text-primary-ink" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              </span>
            );
          })}
        </div>
      </div>
      <div className="clear-both grid grid-cols-7 gap-1.5 sm:max-w-xl">
        {DAYS.map((day) => {
          const open = selected.includes(day);
          return (
            <button
              key={day}
              type="button"
              aria-pressed={open}
              aria-label={DAY_NAMES[day]}
              onClick={() => onToggle(day)}
              className={cn(
                "min-h-11 rounded-lg border text-sm font-medium transition-colors md:min-h-9 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                open
                  ? "border-primary-strong bg-primary-strong text-white hover:bg-copper-800"
                  : "border-input bg-background text-muted-foreground hover:border-primary/50 hover:text-foreground",
              )}
            >
              {day}
            </button>
          );
        })}
      </div>
      <p id={`${id}-closed`} className="mt-2 text-xs text-muted-foreground">
        {closed.length === 0
          ? "Open every day."
          : closed.length === 7
            ? "Choose the days you are open."
            : `Closed on ${closed.map((d) => DAY_NAMES[d]).join(", ").replace(/, ([^,]*)$/, " and $1")}.`}
      </p>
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
          className="min-h-11 w-full bg-transparent px-4 py-2.5 text-base text-text placeholder:text-text/50 focus:outline-none md:min-h-9 md:px-3 md:py-1.5 md:text-sm"
        />
        <button
          type="button"
          onClick={() => setIsMapOpen(true)}
          className="mr-1 flex h-9 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium text-primary-ink hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-7 md:px-2"
        >
          {/* It opens a map to drop a pin, so it says so (a crosshair alone reads as "use my location") */}
          <MapPin className="h-4 w-4" aria-hidden="true" />
          Pin on map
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
