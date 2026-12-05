// The look of the Roles and permissions screen, with no state of its own: it draws what it is given and calls back
// when something is flipped or a role is picked. RoleGrantsPanel owns the loading and saving; keeping the drawing here
// lets a test render it from plain data.
import type { KeyboardEvent } from "react";
import type { GrantHistoryRow } from "@/lib/auth/grants";
import type { RoleGrantRow } from "@/lib/actions/permissions/actions";
import { GRANTEE_LABELS, PERMISSION_GROUPS, PERMISSION_LABELS, type PermissionGroup } from "@/lib/auth/permission-labels";
import { StatusPill, ToggleSwitch } from "@/app/owner-dashboard/settings/settings-ui";
import { cn } from "@/lib/utils";

const GROUP_ORDER: PermissionGroup[] = ["money", "service", "oversight"];

const roleTitle = (role: string) => GRANTEE_LABELS[role]?.title ?? role;
const count = (row: RoleGrantRow) => row.permissions.filter((p) => p.granted).length;

const tabId = (role: string) => `role-tab-${role}`;
const panelId = (role: string) => `role-panel-${role}`;

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function RoleGrantsView({
  roles,
  history,
  activeRole,
  pending,
  onSelect,
  onFlip,
}: {
  roles: RoleGrantRow[];
  history: GrantHistoryRow[];
  activeRole: string;
  pending: boolean;
  onSelect: (role: string) => void;
  onFlip: (role: string, permission: string, next: boolean) => void;
}) {
  const row = roles.find((r) => r.role === activeRole) ?? roles[0];
  if (!row) return <p className="text-sm text-muted-foreground">There is nothing to choose yet.</p>;

  const groups = GROUP_ORDER.map((group) => ({
    group,
    items: row.permissions.filter((p) => PERMISSION_LABELS[p.permission].group === group),
  })).filter((g) => g.items.length > 0);
  const on = count(row);
  const changes = history.filter((h) => h.role === row.role);

  // Arrow keys, Home and End move between the tabs, as in any tab list; only the selected tab is in the tab order.
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = roles.findIndex((r) => r.role === row.role);
    const to =
      event.key === "ArrowRight" ? (at + 1) % roles.length
      : event.key === "ArrowLeft" ? (at - 1 + roles.length) % roles.length
      : event.key === "Home" ? 0
      : event.key === "End" ? roles.length - 1
      : -1;
    if (to < 0) return;
    event.preventDefault();
    onSelect(roles[to].role);
    document.getElementById(tabId(roles[to].role))?.focus();
  };

  return (
    <div className="space-y-6">
      {roles.length > 1 && (
        <div role="tablist" aria-label="Role" onKeyDown={move} className="flex flex-wrap gap-2">
          {roles.map((r) => {
            const selected = r.role === row.role;
            return (
              <button
                key={r.role}
                id={tabId(r.role)}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={panelId(r.role)}
                tabIndex={selected ? 0 : -1}
                onClick={() => onSelect(r.role)}
                className={cn(
                  "inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-sm font-medium transition-colors",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2",
                  selected ? "border-primary-strong bg-primary-strong text-white" : "bg-background text-muted-foreground hover:text-foreground",
                )}
              >
                {roleTitle(r.role)}
                <span
                  className={cn(
                    "rounded-full px-1.5 text-xs tabular-nums",
                    selected ? "bg-white/20" : "bg-muted",
                  )}
                >
                  {count(r)}
                  <span className="sr-only"> extra allowed</span>
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div role="tabpanel" id={panelId(row.role)} aria-labelledby={roles.length > 1 ? tabId(row.role) : undefined} className="space-y-6">
        <div className="rounded-xl bg-muted/50 p-4">
          <p className="text-sm font-semibold">{roleTitle(row.role)}</p>
          <p className="mt-1 text-sm text-muted-foreground">{GRANTEE_LABELS[row.role]?.by_default ?? ""}</p>
          {row.pages && row.pages.length > 0 && (
            <div className="mt-3">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Their menu right now</p>
              <ul className="mt-1.5 flex flex-wrap gap-1.5" aria-label="Pages in their menu">
                {row.pages.map((page) => (
                  <li key={page}>
                    <StatusPill tone="good">{page}</StatusPill>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <p className="text-sm text-muted-foreground" aria-live="polite">
          {on === 0 ? "Nothing extra is allowed yet." : `${on} of ${row.permissions.length} extra ${row.permissions.length === 1 ? "permission is" : "permissions are"} allowed.`}
        </p>

        {groups.map(({ group, items }) => (
          <section key={group} aria-label={PERMISSION_GROUPS[group].title}>
            <h4 className="text-sm font-semibold">{PERMISSION_GROUPS[group].title}</h4>
            <p className="text-xs text-muted-foreground">{PERMISSION_GROUPS[group].hint}</p>
            <div className="mt-3 space-y-5 border-t pt-4">
              {items.map(({ permission, granted }) => {
                const label = PERMISSION_LABELS[permission];
                return (
                  <ToggleSwitch
                    key={permission}
                    checked={granted}
                    onChange={(next) => onFlip(row.role, permission, next)}
                    disabled={pending}
                    label={label.title}
                    description={label.description}
                    badge={label.warning ? <StatusPill tone="warn">Sensitive</StatusPill> : undefined}
                  />
                );
              })}
            </div>
          </section>
        ))}
      </div>

      {changes.length > 0 && (
        <section aria-label="Recent changes">
          <h4 className="text-sm font-semibold">Recent changes to {roleTitle(row.role).toLowerCase()}</h4>
          <ul className="mt-2 divide-y text-sm">
            {changes.slice(0, 8).map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
                <span className="flex items-center gap-2">
                  <StatusPill tone={h.granted ? "good" : "neutral"}>{h.granted ? "Allowed" : "Removed"}</StatusPill>
                  <span>
                    {PERMISSION_LABELS[h.permission as keyof typeof PERMISSION_LABELS]?.title ?? h.permission}
                  </span>
                </span>
                <time dateTime={h.at} className="text-muted-foreground">
                  {when(h.at)}
                </time>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
