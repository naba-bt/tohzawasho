"use client";

// "Separate bar: On / Off, then which categories does the bar make?" (plan 9.3). Off, everything
// goes to the kitchen and the choice of categories is hidden. Lines already in a queue keep the
// station they were placed with; only new orders follow a change here.

import { useEffect, useState, useTransition } from "react";
import { Beer } from "lucide-react";
import toast from "react-hot-toast";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/shadcn-button";
import {
  getStationSettings,
  updateStationSettings,
  type StationSettings,
} from "@/lib/actions/settings/actions";

export default function SeparateBarCard() {
  const [settings, setSettings] = useState<StationSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [isPending, startTransition] = useTransition();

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
    <Card className="p-6">
      <div className="flex items-center gap-2 mb-4">
        <div className="h-9 w-9 rounded-lg bg-primary/10 flex items-center justify-center">
          <Beer className="h-5 w-5 text-primary" />
        </div>
        <div>
          <h2 className="font-semibold text-base">Separate bar</h2>
          <p className="text-xs text-muted-foreground">
            Drinks go to their own bar screen instead of the kitchen
          </p>
        </div>
      </div>

      {error && <p className="text-destructive text-sm">{error}</p>}
      {!settings && !error && <div className="h-16 bg-muted animate-pulse rounded" />}

      {settings && (
        <div className="space-y-4">
          <label className="flex items-center justify-between gap-4">
            <span className="text-sm">My restaurant has a separate bar</span>
            <input
              type="checkbox"
              role="switch"
              checked={settings.separate_bar}
              onChange={toggleBar}
              className="h-5 w-9 accent-primary"
            />
          </label>

          {settings.separate_bar && (
            <div>
              <p className="text-sm font-medium mb-2">Which categories does the bar make?</p>
              {settings.categories.length === 0 && (
                <p className="text-xs text-muted-foreground">No categories yet</p>
              )}
              <div className="space-y-1">
                {settings.categories.map((c) => (
                  <label key={c.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={c.station === "bar"}
                      onChange={() => toggleCategory(c.id)}
                      className="accent-primary"
                    />
                    {c.name}
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground mt-2">
                Dishes already in a queue stay where they are; new orders follow this.
              </p>
            </div>
          )}

          <Button onClick={save} disabled={isPending || !dirty} className="w-full">
            {isPending ? "Saving..." : "Save bar settings"}
          </Button>
        </div>
      )}
    </Card>
  );
}
