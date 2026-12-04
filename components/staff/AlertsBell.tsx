"use client";

// The bell in the staff header (plan "staff notifications", C2, D6, D7). One place for everything about alerts, so the
// screens themselves stay clean:
// - the number of things waiting (requests until answered, new orders until seen), visible on a phone too, where the
//   sidebar is a closed sheet;
// - tapped, a short list of what is waiting ("Table 5 · First order · 2 min"), each opening the Orders page;
// - "Sound" with a test, and "Phone notifications" (on/off/test), which a phone needs to hear anything while its
//   screen is off.

import { Bell, BellRing, Smartphone, Volume2, VolumeX } from "lucide-react";
import { useEffect, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { KIND_LABEL, ageText, bellList, isRequestKind } from "@/lib/utils/attention";
import { playNewOrderSound, unlockSound } from "@/lib/utils/notification-sound";
import { useStaffAlerts } from "./StaffAlerts";
import { usePushSwitch } from "./usePushSwitch";

const small = "h-9 shrink-0 rounded-lg px-3 text-sm font-semibold disabled:opacity-40";

export function AlertsBell() {
  const alerts = useStaffAlerts();
  const push = usePushSwitch();
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const clock = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(clock);
  }, [open]);

  const count = alerts.count;
  const { items, markOrdersSeen } = alerts;
  const { shown: listed, more } = bellList(items); // newest first
  // While the list is open, the new orders it shows count as seen; the ones that did not fit stay on the badge.
  useEffect(() => {
    if (open) markOrdersSeen(bellList(items).shown);
  }, [open, items, markOrdersSeen]);

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setNow(Date.now());
      }}
    >
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={count > 0 ? `Alerts: ${count} waiting` : "Alerts"}
          className="relative flex size-11 items-center justify-center rounded-lg text-stone-700 hover:bg-stone-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
        >
          {count > 0 ? <BellRing className="size-5" aria-hidden /> : <Bell className="size-5" aria-hidden />}
          {count > 0 && (
            <span className="absolute right-1 top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary-strong px-1 text-[0.6875rem] font-bold tabular-nums text-white">
              {count > 99 ? "99+" : count}
            </span>
          )}
          {/* Screen readers hear the count change without the focus moving. */}
          <span className="sr-only" aria-live="polite">
            {count > 0 ? `${count} waiting` : ""}
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 max-w-[calc(100vw-1rem)] p-0">
        {alerts.listsItems && (
          <>
            <p className="px-3 pb-1 pt-3 text-sm font-semibold text-text">Waiting</p>
            {listed.length === 0 ? (
              <p className="px-3 pb-3 pt-1 text-sm text-stone-500">Nothing is waiting.</p>
            ) : (
              <div className="pb-1">
                {listed.map((item) => {
                  const request = isRequestKind(item.kind);
                  return (
                    <DropdownMenuItem key={item.id} onSelect={() => alerts.open(item)} className="mx-1 flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2">
                      <span className={`size-2 shrink-0 rounded-full ${request ? "bg-primary-strong" : "bg-stone-300"}`} aria-hidden />
                      <span className="min-w-0 flex-1 truncate text-sm">
                        <span className="font-semibold text-text">Table {item.table}</span>
                        <span className="text-stone-600"> · {KIND_LABEL[item.kind]}</span>
                      </span>
                      <span className="shrink-0 text-xs tabular-nums text-stone-500">{ageText(item.at, now)}</span>
                    </DropdownMenuItem>
                  );
                })}
                {more > 0 && (
                  <DropdownMenuItem onSelect={() => alerts.open()} className="mx-1 flex min-h-11 cursor-pointer items-center rounded-lg px-2 text-sm font-medium text-primary-ink">
                    {more} more on the Orders page
                  </DropdownMenuItem>
                )}
              </div>
            )}
            <DropdownMenuSeparator className="my-0" />
          </>
        )}

        <div className="space-y-1 p-2">
          <Row
            icon={alerts.sound === "on" ? <Volume2 className="size-4" aria-hidden /> : <VolumeX className="size-4" aria-hidden />}
            label={alerts.sound === "on" ? "Sound is on" : "Sound is off"}
          >
            <button
              type="button"
              className={`${small} border text-stone-700`}
              onClick={() => {
                unlockSound();
                playNewOrderSound();
              }}
            >
              Test
            </button>
          </Row>

          {push.state !== "hidden" && push.state !== "checking" && (
            <Row icon={<Smartphone className="size-4" aria-hidden />} label="Phone notifications" hint={pushHint(push.state)}>
              {push.state === "off" && (
                <button type="button" disabled={push.busy} onClick={push.turnOn} className={`${small} bg-primary-strong text-white active:bg-copper-800`}>
                  Turn on
                </button>
              )}
              {push.state === "on" && (
                <>
                  <button type="button" disabled={push.busy} onClick={push.test} className={`${small} border text-stone-700`}>
                    Test
                  </button>
                  <button type="button" disabled={push.busy} onClick={push.turnOff} className={`${small} text-stone-600 hover:bg-stone-100`}>
                    Off
                  </button>
                </>
              )}
            </Row>
          )}
          {push.message && <p className="px-2 pb-1 text-xs text-stone-600">{push.message}</p>}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function pushHint(state: ReturnType<typeof usePushSwitch>["state"]): string {
  switch (state) {
    case "on":
      return "On. You hear about new orders even when this screen is off.";
    case "off":
      return "Needed to hear anything while this phone's screen is off.";
    case "blocked":
      return "Blocked by this browser. Allow notifications for this site in its settings.";
    case "needs-home-screen":
      return "On iPhone: tap Share, then Add to Home Screen, and open the app from there.";
    default:
      return "";
  }
}

function Row({ icon, label, hint, children }: { icon: React.ReactNode; label: string; hint?: string; children?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 rounded-lg px-2 py-1.5">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-stone-100 text-stone-700">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-text">{label}</span>
        {hint && <span className="block text-xs leading-snug text-stone-500">{hint}</span>}
      </span>
      {children && <span className="flex shrink-0 gap-1">{children}</span>}
    </div>
  );
}
