"use client";

// "Call a waiter" (plan "staff notifications", 5.4): the owner's one switch. On, every table's menu has a Call a waiter
// button, whether or not the restaurant takes orders from phones; the owner sees the call on Tables and
// Orders, the waiters on Orders, and it rings on their phones. Off ends any open call. It saves the moment it is flipped,
// like the Pause button.

import { useCallback, useEffect, useState, useTransition } from "react";
import { ConciergeBell } from "lucide-react";
import toast from "react-hot-toast";
import { getWaiterCallSetting, setWaiterCallEnabled } from "@/lib/actions/waiter-call/actions";
import { SectionError, SectionSkeleton, SettingsSection, ToggleSwitch } from "./settings-ui";

export default function WaiterCallCard({ premium }: { premium: boolean }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const load = useCallback(async () => {
    setError(null);
    const result = await getWaiterCallSetting();
    if (result.success) setEnabled(result.enabled);
    else setError(result.error);
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    return () => clearTimeout(first);
  }, [load]);

  const flip = (next: boolean) => {
    const before = enabled;
    setEnabled(next);
    startTransition(async () => {
      const result = await setWaiterCallEnabled(next);
      if (result.success) toast.success(next ? "Guests can now call a waiter" : "Call a waiter is off");
      else {
        setEnabled(before);
        toast.error(result.error);
      }
    });
  };

  return (
    <SettingsSection
      icon={ConciergeBell}
      title="Call a waiter"
      description="A button on every table's menu, so guests can ask for service without getting up."
    >
      {error && <SectionError message={error} onRetry={load} />}
      {enabled === null && !error && <SectionSkeleton rows={1} />}
      {enabled !== null && (
        <ToggleSwitch
          checked={enabled}
          onChange={flip}
          disabled={isPending}
          label="Let guests call a waiter"
          description={
            enabled
              ? premium
                ? "You see each call on Tables and Orders, your waiters on Orders. It rings on your phones too."
                : "You see and hear each call while Toh Zawa Sho is open."
              : "Guests don't see the button."
          }
        />
      )}
    </SettingsSection>
  );
}
