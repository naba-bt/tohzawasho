"use client";

// "Separate bar: On / Off, then which categories does the bar make?" (plan 9.3). Off, everything
// goes to the kitchen and the choice of categories is hidden. Lines already in a queue keep the
// station they were placed with; only new orders follow a change here.

import { useEffect, useId, useState, useTransition } from "react";
import { Beer } from "lucide-react";
import toast from "react-hot-toast";
import { SaveRow, SettingsSection, ToggleSwitch } from "./settings-section";
import {
  getStationSettings,
  updateStationSettings,
  type StationSettings,
} from "@/lib/actions/settings/actions";

export default function SeparateBarCard({ variant = "page" }: { variant?: "page" | "card" }) {
  const [settings, setSettings] = useState<StationSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [isPending, startTransition] = useTransition();
  const switchLabelId = useId();

  useEffect(() => {
    getStationSettings().then((result) => {
      if (result.success && result.data) setSettings(result.data);
      else setError(result.error ?? "Failed to load");
    });
  }, []);

  const toggleBar = () => {
    if (!settings) return;
    setSettings({ ...settings, separate_bar: !settings.separate_bar });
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

  return (
    <SettingsSection
      variant={variant}
      icon={<Beer className="h-5 w-5" />}
      title="Separate bar"
      description="Drinks go to their own bar screen instead of the kitchen."
    >
      {error && <p className="text-destructive text-sm">{error}</p>}
      {!settings && !error && <div className="h-16 bg-muted animate-pulse rounded" />}

      {settings && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <span id={switchLabelId} className="text-sm">
              My restaurant has a separate bar
            </span>
            <ToggleSwitch
              checked={settings.separate_bar}
              onCheckedChange={toggleBar}
              aria-labelledby={switchLabelId}
            />
          </div>

          {settings.separate_bar && (
            <fieldset>
              <legend className="text-sm font-medium mb-1">Which categories does the bar make?</legend>
              {settings.categories.length === 0 && (
                <p className="text-xs text-muted-foreground">No categories yet. Add some on the Menu page.</p>
              )}
              <div>
                {settings.categories.map((c) => (
                  <label key={c.id} className="flex min-h-11 items-center gap-3 text-sm">
                    <input
                      type="checkbox"
                      checked={c.station === "bar"}
                      onChange={() => toggleCategory(c.id)}
                      className="h-5 w-5 accent-primary"
                    />
                    {c.name}
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground mt-2">
                Dishes already in a queue stay where they are; new orders follow this.
              </p>
            </fieldset>
          )}

          <SaveRow dirty={dirty} pending={isPending} label="Save bar settings" onClick={save} />
        </div>
      )}
    </SettingsSection>
  );
}
