// app/super-admin-dashboard/account-history/page.tsx
// Who changed which account, across every restaurant and the platform: created, removed, renamed, reset, invited,
// recovered. For the super admin. Newest first, a page at a time, optionally for one restaurant or the platform itself.
import Link from "next/link";
import { redirect } from "next/navigation";
import { getPlatformAccountHistory } from "@/lib/actions/audit/actions";
import { describeEntry, roleName, when } from "@/components/employee/AccountHistory";
import { homeAfterRefusal } from "@/lib/auth/refusal";
import { PLATFORM_HOME } from "@/lib/auth/routing";
import { isAuditUiEnabled } from "@/lib/audit/flag";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function AccountHistoryPage({ searchParams }: { searchParams: SearchParams }) {
  // With the Activity pages on, this one is replaced (its history is part of Activity). Off, it stays exactly as it was.
  if (isAuditUiEnabled()) redirect("/super-admin-dashboard/activity");
  const params = await searchParams;
  const requestedPage = Number.parseInt(first(params.page) ?? "1", 10);
  const result = await getPlatformAccountHistory({ page: Number.isFinite(requestedPage) ? requestedPage : 1, scope: first(params.scope) }).catch(() => null);
  if (!result?.success) redirect(homeAfterRefusal(PLATFORM_HOME, result?.error));
  const { entries, page, hasMore, scope, restaurants } = result.audit;
  const link = (nextPage: number) => `?${new URLSearchParams({ ...(scope !== "all" ? { scope } : {}), page: String(nextPage) })}`;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 px-4 pb-10 sm:px-6">
      <div>
        <h1 className="text-2xl font-semibold">Account history</h1>
        <p className="text-sm text-muted-foreground">Who created, removed, renamed, reset, invited or recovered which account, newest first.</p>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-2">
        <label className="text-sm">
          <span className="mb-1 block font-medium">Show</span>
          <select name="scope" defaultValue={scope} className="rounded-md border bg-background px-3 py-2 text-sm">
            <option value="all">Everything</option>
            <option value="platform">The platform itself (admins, recoveries)</option>
            {restaurants.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted">
          Filter
        </button>
      </form>

      {entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{page > 1 ? "No more entries." : "Nothing yet. Account changes will be listed here."}</p>
      ) : (
        <ul className="divide-y rounded-xl border bg-background shadow-sm">
          {entries.map((entry) => (
            <li key={entry.id} className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 text-sm">
              <span>
                {describeEntry(entry)}
                {entry.actor_role ? <span className="text-muted-foreground"> · by {roleName(entry.actor_role).toLowerCase()}</span> : null}
                <span className="text-muted-foreground"> · {entry.restaurant ?? "platform"}</span>
              </span>
              <time dateTime={new Date(entry.at).toISOString()} className="text-xs text-muted-foreground">
                {when(entry.at)}
              </time>
            </li>
          ))}
        </ul>
      )}

      <nav className="flex justify-between text-sm" aria-label="Pages">
        {page > 1 ? (
          <Link href={link(page - 1)} className="underline">
            Newer
          </Link>
        ) : (
          <span />
        )}
        {hasMore ? (
          <Link href={link(page + 1)} className="underline">
            Older
          </Link>
        ) : null}
      </nav>
    </div>
  );
}
