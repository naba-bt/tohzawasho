"use client";

// Who gets which extra permissions (plan phase 1b). One panel for both screens: the restaurant owner's (Settings) and the
// super admin's (platform). For each role it lists what the role does by default and one switch per permission that may
// be added. A switch saves the moment it is flipped; turning on something about money, revenue or the whole platform asks
// first. The server decides what is allowed; this only shows it, and shows the same list the server returned.

import { useCallback, useEffect, useState, useTransition } from "react";
import { ShieldCheck } from "lucide-react";
import toast from "react-hot-toast";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SectionError, SectionSkeleton, SettingsSection, ToggleSwitch } from "@/app/owner-dashboard/settings/settings-ui";
import {
  getPlatformGrants,
  getRoleGrants,
  setPlatformGrant,
  setRoleGrant,
  type GrantsResult,
} from "@/lib/actions/permissions/actions";
import { GRANTEE_LABELS, PERMISSION_LABELS } from "@/lib/auth/permission-labels";

type Loaded = Extract<GrantsResult, { success: true }>;

const ACTIONS = {
  restaurant: { load: getRoleGrants, save: setRoleGrant },
  platform: { load: getPlatformGrants, save: setPlatformGrant },
} as const;

const WORDS = {
  restaurant: {
    description:
      "Choose what each role can do beyond its usual work. Everything starts off, as it is today. A change applies the next time they open a page.",
  },
  platform: {
    description:
      "Choose what platform admins can do beyond their usual work. Everything starts off. A change applies the next time they open a page.",
  },
} as const;

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export default function RoleGrantsPanel({ scope }: { scope: "restaurant" | "platform" }) {
  const { load: loadAction, save } = ACTIONS[scope];
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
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
      {data && data.roles.length === 0 && <p className="text-sm text-muted-foreground">There is nothing to choose yet.</p>}
      {data && (
        <div className="space-y-8">
          {data.roles.map((row) => (
            <div key={row.role}>
              <h4 className="text-sm font-semibold">{GRANTEE_LABELS[row.role]?.title ?? row.role}</h4>
              <p className="mt-0.5 text-sm text-muted-foreground">
                Usually: {GRANTEE_LABELS[row.role]?.by_default ?? ""}
              </p>
              <div className="mt-4 space-y-5">
                {row.permissions.map(({ permission, granted }) => {
                  const label = PERMISSION_LABELS[permission];
                  return (
                    <ToggleSwitch
                      key={permission}
                      checked={granted}
                      onChange={(next) => flip(row.role, permission, next)}
                      disabled={isPending}
                      label={label.title}
                      description={label.description}
                    />
                  );
                })}
              </div>
            </div>
          ))}

          {data.history.length > 0 && (
            <div>
              <h4 className="text-sm font-semibold">Recent changes</h4>
              <ul className="mt-2 divide-y text-sm">
                {data.history.slice(0, 8).map((h) => (
                  <li key={h.id} className="flex flex-wrap justify-between gap-x-4 py-1.5">
                    <span>
                      {h.granted ? "Added" : "Removed"}: {PERMISSION_LABELS[h.permission as keyof typeof PERMISSION_LABELS]?.title ?? h.permission} (
                      {GRANTEE_LABELS[h.role]?.title.toLowerCase() ?? h.role})
                    </span>
                    <span className="text-muted-foreground">{when(h.at)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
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
