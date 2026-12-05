// components/audit/ActivityView.tsx
// The Activity list both pages share (docs/plans/audit-logging.md, section 9). A server component with no client JavaScript: the
// filters are a GET form, the paging is a link, a row expands with a native <details>. What it shows is exactly what the query
// returned; the page hides what the server would refuse, it does not enforce anything.
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ActivityPage } from "@/lib/actions/audit/actions";
import { activityChips, activityQueryString } from "@/lib/audit/activity-query";
import {
  changeLines,
  describeActor,
  describeEvent,
  detailLines,
  groupLabel,
  restaurantLabel,
  roleLabel,
  securityReason,
  securityResult,
} from "@/lib/audit/describe";
import { AUDIT_GROUPS } from "@/lib/audit/events";
import type { ActivityRow } from "@/lib/audit/query";
import { APP_TIME_ZONE } from "@/lib/utils/timezone";

export type ActivityMode = "platform" | "restaurant";

const when = (at: string) =>
  new Date(at).toLocaleString("en-GB", { timeZone: APP_TIME_ZONE, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

const field = "rounded-md border bg-background px-3 py-2 text-sm";

export function ActivityView({ activity, mode, basePath }: { activity: ActivityPage; mode: ActivityMode; basePath: string }) {
  const { query, rows, nextCursor, can, groups, options } = activity;
  const href = (qs: string) => (qs ? `${basePath}?${qs}` : basePath);
  const platform = mode === "platform";
  const security = query.tab === "security";
  const names = {
    where: Object.fromEntries(options.map((o) => [o.id, o.name])),
    by: Object.fromEntries(options.map((o) => [o.id, o.name])),
  };
  const chips = activityChips(query, platform ? { where: names.where } : { by: names.by });
  const filtered = chips.length > 0;
  const securityLabel = platform ? "Sign-ins and refusals" : "Sign-ins";

  return (
    <div className="space-y-5">
      {can.security ? (
        <nav aria-label="Activity sections" className="flex gap-1 border-b">
          {[
            { tab: "activity" as const, label: platform ? "Activity" : "Changes" },
            { tab: "security" as const, label: securityLabel },
          ].map((t) => (
            <Link
              key={t.tab}
              href={href(activityQueryString({ ...query, tab: t.tab, group: "", outcome: "", cursor: "" }))}
              aria-current={query.tab === t.tab ? "page" : undefined}
              className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${query.tab === t.tab ? "border-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
            >
              {t.label}
            </Link>
          ))}
        </nav>
      ) : null}

      <form method="get" action={basePath} className="flex flex-wrap items-end gap-3" aria-label="Filter activity">
        {security ? <input type="hidden" name="tab" value="security" /> : null}
        {platform ? (
          <label className="text-sm">
            <span className="mb-1 block font-medium">Where</span>
            <select name="where" defaultValue={query.where} className={field}>
              <option value="all">Everywhere</option>
              <option value="platform">The platform itself</option>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="text-sm">
          <span className="mb-1 block font-medium">Done by</span>
          <select name="by" defaultValue={query.by} className={field}>
            <option value="">Anyone</option>
            <option value="team">Tho Zawa Sho team</option>
            {platform ? <option value="staff">Restaurant staff</option> : null}
            {!platform
              ? options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))
              : null}
          </select>
        </label>
        {!security ? (
          <label className="text-sm">
            <span className="mb-1 block font-medium">What</span>
            <select name="group" defaultValue={query.group} className={field}>
              <option value="">Everything</option>
              {groups.map((g) => (
                <option key={g} value={g}>
                  {AUDIT_GROUPS[g]}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label className="text-sm">
            <span className="mb-1 block font-medium">Result</span>
            <select name="outcome" defaultValue={query.outcome} className={field}>
              <option value="">Any</option>
              <option value="success">Succeeded</option>
              <option value="failed">Failed</option>
              <option value="denied">Refused</option>
            </select>
          </label>
        )}
        <label className="text-sm">
          <span className="mb-1 block font-medium">From</span>
          <input type="date" name="from" defaultValue={query.from} className={field} />
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-medium">To</span>
          <input type="date" name="to" defaultValue={query.to} className={field} />
        </label>
        <button type="submit" className="rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted">
          Apply
        </button>
        {filtered ? (
          <Link href={basePath} className="py-2 text-sm underline">
            Clear filters
          </Link>
        ) : null}
      </form>

      {chips.length > 0 ? (
        <ul className="flex flex-wrap gap-2" aria-label="Active filters">
          {chips.map((chip) => (
            <li key={chip.key}>
              <Link href={href(chip.without)} className="inline-flex items-center gap-1 rounded-full border bg-muted px-3 py-1 text-xs hover:bg-muted/70">
                {chip.label}
                <span aria-hidden>×</span>
                <span className="sr-only">Remove this filter</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}

      {platform && can.export && !security ? <ExportForm activity={activity} /> : null}

      {rows.length === 0 ? (
        <div className="rounded-xl border border-dashed px-4 py-12 text-center text-sm text-muted-foreground">
          {filtered || query.cursor ? (
            <>
              Nothing matches these filters.{" "}
              <Link href={basePath} className="underline">
                Clear filters
              </Link>
            </>
          ) : (
            "Nothing has been recorded yet"
          )}
        </div>
      ) : security && platform ? (
        <SecurityTable rows={rows} />
      ) : (
        <ul className="divide-y rounded-xl border bg-background shadow-sm">
          {rows.map((row) => (
            <ActivityRowItem key={row.feedId} row={row} platform={platform} />
          ))}
        </ul>
      )}

      {activity.windowDays ? (
        <p className="text-xs text-muted-foreground">Showing the last {activity.windowDays} days. Choose a From date to see older entries.</p>
      ) : null}
      <nav className="flex justify-between text-sm" aria-label="Pages">
        {query.cursor ? (
          <Link href={href(activityQueryString({ ...query, cursor: "" }))} className="underline">
            Back to newest
          </Link>
        ) : (
          <span />
        )}
        {nextCursor ? (
          <Link href={href(activityQueryString({ ...query, cursor: nextCursor }))} className="underline">
            Older
          </Link>
        ) : null}
      </nav>
    </div>
  );
}

function ActivityRowItem({ row, platform }: { row: ActivityRow; platform: boolean }) {
  const changes = changeLines(row);
  const facts = detailLines(row);
  const expandable = changes.length > 0 || facts.length > 0 || !!row.requestId || (platform && !!row.actorRole);
  const body = (
    <>
      <p className="text-sm">
        <span className="font-medium">{describeActor(row)}</span> {describeEvent(row)}
      </p>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        {platform ? <span>{restaurantLabel(row)}</span> : null}
        {groupLabel(row.action) ? <Badge variant="outline">{groupLabel(row.action)}</Badge> : null}
        {row.outcome !== "success" ? <Badge variant="secondary">{row.outcome === "denied" ? "Refused" : "Failed"}</Badge> : null}
        <time dateTime={new Date(row.at).toISOString()}>{when(row.at)}</time>
      </div>
    </>
  );
  if (!expandable) return <li className="px-4 py-3">{body}</li>;
  return (
    <li className="px-4 py-3">
      <details>
        <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">{body}</summary>
        <dl className="mt-3 space-y-1 border-t pt-3 text-xs">
          {changes.map((c) => (
            <div key={c.field} className="flex flex-wrap gap-x-2">
              <dt className="font-medium">{c.field}</dt>
              <dd>{c.from === null ? c.to : `${c.from} → ${c.to}`}</dd>
            </div>
          ))}
          {facts.map((f) => (
            <div key={f.field} className="flex flex-wrap gap-x-2">
              <dt className="font-medium">{f.field}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
          {platform && row.actorRole ? (
            <div className="flex flex-wrap gap-x-2">
              <dt className="font-medium">Role</dt>
              <dd>{roleLabel(row.actorRole)}</dd>
            </div>
          ) : null}
          {row.requestId ? (
            <div className="flex flex-wrap gap-x-2">
              <dt className="font-medium">Request</dt>
              <dd className="break-all">{row.requestId}</dd>
            </div>
          ) : null}
        </dl>
      </details>
    </li>
  );
}

function SecurityTable({ rows }: { rows: ActivityRow[] }) {
  return (
    <div className="rounded-xl border bg-background shadow-sm">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Time</TableHead>
            <TableHead>Result</TableHead>
            <TableHead>Account</TableHead>
            <TableHead>Where</TableHead>
            <TableHead>IP</TableHead>
            <TableHead>Device</TableHead>
            <TableHead>Reason</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.feedId}>
              <TableCell>
                <time dateTime={new Date(row.at).toISOString()}>{when(row.at)}</time>
              </TableCell>
              <TableCell>
                <Badge variant={securityResult(row.action, row.outcome) === "Signed in" ? "outline" : "secondary"}>{securityResult(row.action, row.outcome)}</Badge>
              </TableCell>
              <TableCell>{row.actorLabel?.trim() || "Unknown account"}</TableCell>
              <TableCell>{restaurantLabel(row)}</TableCell>
              <TableCell>{row.ip ?? ""}</TableCell>
              <TableCell className="max-w-[16rem] truncate" title={row.userAgent ?? undefined}>
                {row.userAgent ?? ""}
              </TableCell>
              <TableCell>{securityReason(row) || describeEvent({ ...row, outcome: "success" })}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function ExportForm({ activity }: { activity: ActivityPage }) {
  const { query } = activity;
  return (
    <details className="rounded-lg border px-4 py-3 text-sm">
      <summary className="cursor-pointer font-medium">Export CSV</summary>
      <form method="post" action="/api/admin/activity/export" className="mt-3 flex flex-wrap items-end gap-3">
        <input type="hidden" name="where" value={query.where} />
        <input type="hidden" name="by" value={query.by} />
        <input type="hidden" name="group" value={query.group} />
        <label className="text-sm">
          <span className="mb-1 block font-medium">From (required)</span>
          <input type="date" name="from" required defaultValue={query.from} className={field} />
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-medium">To (required)</span>
          <input type="date" name="to" required defaultValue={query.to} className={field} />
        </label>
        <p className="basis-full text-xs text-muted-foreground">
          The export is itself recorded in this log. At most 10,000 rows are exported; if there are more, only the newest are included.
        </p>
        <button type="submit" className="rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted">
          Export and record it
        </button>
      </form>
    </details>
  );
}
