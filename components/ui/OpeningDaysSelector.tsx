import { errorClass, labelClass } from "@/components/ui/field-styles";
import { cn } from "@/lib/utils";

interface OpeningDaysSelectorProps {
  selectedDays: string[];
  onChange: (day: string) => void;
  onPresetSelect: (preset: "all" | "weekdays" | "weekends") => void;
  error?: string;
}

export default function OpeningDaysSelector({
  selectedDays,
  onChange,
  onPresetSelect,
  error,
}: OpeningDaysSelectorProps) {
  const daysOfWeek = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  const isAllSelected = selectedDays.length === 7;
  const isWeekdaysSelected =
    selectedDays.length === 5 &&
    ["Mon", "Tue", "Wed", "Thu", "Fri"].every((day) =>
      selectedDays.includes(day)
    );
  const isWeekendsSelected =
    selectedDays.length === 2 &&
    ["Sat", "Sun"].every((day) => selectedDays.includes(day));

  const presets = [
    { value: "all", label: "Every day", on: isAllSelected },
    { value: "weekdays", label: "Weekdays", on: isWeekdaysSelected },
    { value: "weekends", label: "Weekends", on: isWeekendsSelected },
  ] as const;

  const choice = (on: boolean) =>
    cn(
      "min-h-11 rounded-full border text-sm font-medium min-[360px]:text-[0.9375rem] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
      on
        ? "border-copper-700 bg-copper-700 text-white"
        : "border-[#8C817B] bg-white text-serve-strong hover:border-serve hover:bg-copper-50"
    );

  return (
    <fieldset aria-describedby={error ? "opening-days-error" : undefined} data-invalid={error ? true : undefined}>
      <legend className={labelClass}>Opening days</legend>

      <div className="mb-2 grid grid-cols-3 gap-2">
        {presets.map((p) => (
          <button key={p.value} type="button" aria-pressed={p.on} className={choice(p.on)} onClick={() => onPresetSelect(p.value)}>
            {p.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-4 gap-2 sm:grid-cols-7">
        {daysOfWeek.map((day) => (
          <button
            key={day}
            type="button"
            aria-pressed={selectedDays.includes(day)}
            className={choice(selectedDays.includes(day))}
            onClick={() => onChange(day)}
          >
            {day}
          </button>
        ))}
      </div>

      {error && (
        <p id="opening-days-error" className={errorClass}>
          {error}
        </p>
      )}
    </fieldset>
  );
}
