import { cn } from "@/lib/utils";

/**
 * A small switch of two or three choices in a card's header (Popular combinations: 2 or 3 items; Best sellers:
 * All, Food or Drinks). Every choice is a pressed / not pressed button, 44px high on a phone.
 */
export function SegmentedControl<T extends string | number>({
  label,
  options,
  value,
  onChange,
}: {
  /** What the control chooses, read out with the group. */
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex gap-1 rounded-lg bg-muted p-1">
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "min-h-11 whitespace-nowrap rounded-md px-3 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:min-h-9",
              active ? "bg-primary-strong text-white shadow-sm" : "text-foreground hover:bg-background/70",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
