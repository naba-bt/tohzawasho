"use client";

// "Sound is off": one slim line under the header while the browser will not let the staff app make sound (plan "staff
// notifications", A1). Any tap anywhere turns it on (StaffAlerts), so the line goes away by itself the moment someone
// touches the screen. Shown to every staff member: a kitchen phone propped on a shelf is the one that needs it most.

import { VolumeX } from "lucide-react";
import { unlockSound } from "@/lib/utils/notification-sound";
import { useStaffAlerts } from "./StaffAlerts";

// Full width: the alerts bell sits in the page's header (PageHeader), not beside this line.
export function SoundBar() {
  const { sound } = useStaffAlerts();
  if (sound === "on") return null;
  return (
    <div role="status" className="mx-4 mb-2 flex items-center gap-3 rounded-lg bg-copper-50 px-3 sm:mx-6 py-2 text-sm text-primary-ink print:hidden">
      <VolumeX className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">Sound is off. Tap anywhere to turn it on.</span>
      <button type="button" onClick={unlockSound} className="h-9 shrink-0 rounded-lg bg-primary-strong px-3 font-semibold text-white active:bg-copper-800">
        Turn on
      </button>
    </div>
  );
}
