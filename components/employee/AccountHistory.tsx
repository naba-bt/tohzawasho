// components/employee/AccountHistory.tsx
// Recent changes to accounts in this restaurant: who created, renamed, reset or removed whom. Shown to the owner.
import Link from "next/link";
import type { AuditRow } from "@/lib/auth/accounts";

const ROLE_NAMES: Record<string, string> = {
  "super-admin": "Platform owner",
  "platform-admin": "Platform admin",
  "restaurant-owner": "Owner",
  "restaurant-admin": "Admin",
  waiter: "Waiter",
  kitchen: "Kitchen",
  bar: "Bar",
};
export const roleName = (role: string | null) => (role ? (ROLE_NAMES[role] ?? role) : "");

export function describeEntry(entry: Pick<AuditRow, "action" | "target_label" | "from_role" | "to_role">): string {
  const who = entry.target_label ?? "an account";
  switch (entry.action) {
    case "create":
      return `Created ${who} as ${roleName(entry.to_role)}`;
    case "remove":
      return `Removed ${who}`;
    case "role_change":
      return `Changed ${who} from ${roleName(entry.from_role)} to ${roleName(entry.to_role)}`;
    case "password_reset":
      return `Reset the password of ${who}`;
    case "username_change":
      return `Changed the username of ${who}`;
    case "invite_create":
      return `Invited ${who} as ${roleName(entry.to_role)}`;
    case "invite_resend":
      return `Sent ${who} a new invitation link`;
    case "invite_revoke":
      return `Cancelled the invitation for ${who}`;
    case "recovery":
      return `Reopened ${who} after account recovery`;
    default:
      return `Changed ${who}`;
  }
}

export const when = (at: string) =>
  new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function AccountHistory({ entries, activityHref }: { entries: AuditRow[]; activityHref?: string }) {
  return (
    <section aria-labelledby="account-history" className="mx-auto w-full max-w-[110rem] px-4 pb-10 sm:px-6">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="account-history" className="text-lg font-semibold">
          Recent changes
        </h2>
        {activityHref ? (
          <Link href={activityHref} className="text-sm underline">
            See all activity
          </Link>
        ) : null}
      </div>
      {entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing yet. Changes to staff accounts will be listed here.</p>
      ) : (
        <ul className="divide-y rounded-xl border bg-background shadow-sm">
          {entries.map((entry) => (
            <li key={entry.id} className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 text-sm">
              <span>
                {describeEntry(entry)}
                {entry.actor_role ? <span className="text-muted-foreground"> · by {roleName(entry.actor_role).toLowerCase()}</span> : null}
              </span>
              <time dateTime={new Date(entry.at).toISOString()} className="text-xs text-muted-foreground">
                {when(entry.at)}
              </time>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
