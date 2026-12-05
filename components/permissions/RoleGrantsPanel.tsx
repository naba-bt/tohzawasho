"use client";

// Who gets which extra permissions (plan phase 1b). One panel for both screens: the restaurant owner's (Settings) and the
// super admin's (platform). For each role it lists what the role does by default and one switch per permission that may
// be added. A switch saves the moment it is flipped; turning on something about money, revenue or the whole platform asks
// first. The server decides what is allowed; this only shows it, and shows the same list the server returned.

import { useCallback, useEffect, useState, useTransition } from "react";
import { ShieldCheck } from "lucide-react";
import toast from "react-hot-toast";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SectionError, SectionSkeleton, SettingsSection } from "@/app/owner-dashboard/settings/settings-ui";
import {
  getPlatformGrants,
  getRoleGrants,
  setPlatformGrant,
  setRoleGrant,
  type GrantsResult,
} from "@/lib/actions/permissions/actions";
import { GRANTEE_LABELS, PERMISSION_LABELS } from "@/lib/auth/permission-labels";
import { RoleGrantsView } from "./RoleGrantsView";

type Loaded = Extract<GrantsResult, { success: true }>;

const ACTIONS = {
  restaurant: { load: getRoleGrants, save: setRoleGrant },
  platform: { load: getPlatformGrants, save: setPlatformGrant },
} as const;

const WORDS = {
  restaurant: {
    description:
      "Pick a role, then choose what it may do beyond its usual work, including whether restaurant admins see the Dashboard and Activity. A change applies the next time they open a page.",
  },
  platform: {
    description:
      "Choose what platform admins can do beyond their usual work. Everything starts off. A change applies the next time they open a page.",
  },
} as const;

export default function RoleGrantsPanel({ scope }: { scope: "restaurant" | "platform" }) {
  const { load: loadAction, save } = ACTIONS[scope];
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeRole, setActiveRole] = useState("");
  const [asking, setAsking] = useState<{ role: string; permission: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  const load = useCallback(async () => {
    setError(null);
    const result = await loadAction();
    if (result.success) setData(result);
    else setError(result.error);
  }, [loadAction]);

  useEffect(() => {
    const first = setTimeout(load, 0);
    return () => clearTimeout(first);
  }, [load]);

  const apply = (role: string, permission: string, granted: boolean) => {
    startTransition(async () => {
      const result = await save({ role, permission, granted });
      if (!result.success) {
        toast.error(result.error ?? "Could not save that");
        return;
      }
      toast.success(granted ? "Permission added" : "Permission removed");
      await load(); // what the server now has, including the history
    });
  };

  const flip = (role: string, permission: string, next: boolean) => {
    if (next && PERMISSION_LABELS[permission as keyof typeof PERMISSION_LABELS]?.warning) setAsking({ role, permission });
    else apply(role, permission, next);
  };

  // Turned off by the server (the feature flag): nothing to show, and nothing is offered.
  if (data && !data.enabled) return null;

  const asked = asking ? PERMISSION_LABELS[asking.permission as keyof typeof PERMISSION_LABELS] : null;
  const askedRole = asking ? GRANTEE_LABELS[asking.role]?.title.toLowerCase() : "";

  return (
    <SettingsSection
      icon={ShieldCheck}
      title="Roles and permissions"
      description={WORDS[scope].description}
    >
      {error && <SectionError message={error} onRetry={load} />}
      {!data && !error && <SectionSkeleton rows={3} />}
      {data && (
        <RoleGrantsView
          roles={data.roles}
          history={data.history}
          activeRole={activeRole}
          pending={isPending}
          onSelect={setActiveRole}
          onFlip={flip}
        />
      )}

      <ConfirmDialog
        open={asking !== null}
        title={asked ? `Let ${askedRole} do this?` : ""}
        description={asked ? `${asked.title}. ${asked.warning ?? ""}` : undefined}
        confirmLabel="Yes, allow it"
        isPending={isPending}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          if (asking) apply(asking.role, asking.permission, true);
          setAsking(null);
        }}
      />
    </SettingsSection>
  );
}
