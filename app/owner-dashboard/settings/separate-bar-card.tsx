"use client";

// "Separate bar: On / Off, then which categories does the bar make?" (plan 9.3). Off, everything
// goes to the kitchen and the choice of categories is hidden. Lines already in a queue keep the
// station they were placed with; only new orders follow a change here.

import { useCallback, useEffect, useState, useTransition } from "react";
import { Beer, Check } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/shadcn-button";
import {
  getStationSettings,
  updateStationSettings,
  type StationSettings,
} from "@/lib/actions/settings/actions";
import {
  ChoiceChip,
  SaveState,
  SectionError,
  SectionSkeleton,
  SettingsSection,
  ToggleSwitch,
} from "./settings-ui";

export default function SeparateBarCard() {
  const [settings, setSettings] = useState<StationSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [isPending, startTransition] = useTransition();

  const load = useCallback(() => {
    setError(null);
    getStationSettings().then((result) => {
      if (result.success && result.data) setSettings(result.data);
      else setError(result.error ?? "Failed to load");
    });
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    return () => clearTimeout(first);
  }, [load]);

  const setBar = (on: boolean) => {
    if (!settings) return;
    setSettings({ ...settings, separate_bar: on });
    setDirty(true);
  };

  const toggleCategory = (id: string) => {
    if (!settings) return;
    setSettings({
      ...settings,
      categories: settings.categories.map((c) =>
        c.id === id ? { ...c, station: c.station === "bar" ? "kitchen" : "bar" } : c,
      ),
    });
    setDirty(true);
  };

  const save = () => {
    if (!settings) return;
    startTransition(async () => {
      const result = await updateStationSettings({
        separate_bar: settings.separate_bar,
        bar_category_ids: settings.categories.filter((c) => c.station === "bar").map((c) => c.id),
      });
      if (result.success) {
        toast.success("Bar settings saved");
        setDirty(false);
      } else {
        toast.error(result.error ?? "Failed to save");
      }
    });
  };

  const barCount = settings?.categories.filter((c) => c.station === "bar").length ?? 0;

  return (
    <SettingsSection
      icon={Beer}
      title="Separate bar"
      description="Send drinks to their own bar screen, so the kitchen only sees the food."
      footer={
        settings && (
          <>
            <SaveState dirty={dirty} />
            <Button size="sm" className="max-sm:h-10" onClick={save} disabled={isPending || !dirty}>
              {isPending ? "Saving..." : "Save changes"}
            </Button>
          </>
        )
      }
    >
      {error && <SectionError message={error} onRetry={load} />}
      {!settings && !error && <SectionSkeleton rows={2} />}

      {settings && (
        <div className="space-y-6">
          <ToggleSwitch
            checked={settings.separate_bar}
            onChange={setBar}
            label="My restaurant has a separate bar"
            description={settings.separate_bar ? "Drinks go to the bar screen." : "Everything goes to the kitchen screen."}
          />

          {settings.separate_bar && (
            <div className="border-t pt-5">
              <div className="flex items-baseline justify-between gap-3">
                <p className="text-sm font-medium">Which categories does the bar make?</p>
                {settings.categories.length > 0 && (
                  <p className="text-sm tabular-nums text-muted-foreground">
                    {barCount} of {settings.categories.length}
                  </p>
                )}
              </div>

              {settings.categories.length === 0 ? (
                <p className="mt-3 rounded-lg border border-dashed px-4 py-5 text-center text-sm text-muted-foreground">
                  No categories yet. Add some in Menu Setup, then choose the bar&apos;s here.
                </p>
              ) : (
                <div className="mt-3 flex flex-wrap gap-2">
                  {settings.categories.map((c) => (
                    <ChoiceChip key={c.id} selected={c.station === "bar"} onToggle={() => toggleCategory(c.id)}>
                      {c.station === "bar" && <Check className="size-3.5" strokeWidth={2.5} aria-hidden />}
                      {c.name}
                    </ChoiceChip>
                  ))}
                </div>
              )}
              <p className="mt-3 text-sm text-muted-foreground">
                Dishes already in a queue stay where they are. New orders follow this.
              </p>
            </div>
          )}
        </div>
      )}
    </SettingsSection>
  );
}
