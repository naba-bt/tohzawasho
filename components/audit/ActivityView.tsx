// components/audit/ActivityView.tsx
// The Activity list both pages share (docs/plans/audit-logging.md, section 9). A server component with no client JavaScript: every
// filter is a link or a GET form, the paging is a link, a row expands with a native <details>. What it shows is exactly what the
// query returned; the page hides what the server would refuse, it does not enforce anything.
//
// Reading order: a timeline grouped by day. Each row has an icon, a short title, who and when, the figure that matters on the
// right, and (when there is more to say) opens into labelled lines. The words come from lib/audit/describe.ts.
import type { ReactNode } from "react";
import Link from "next/link";
import { Check, ChevronDown, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ActivityPage } from "@/lib/actions/audit/actions";
import { DEFAULT_RANGE_DAYS, activityChips, activityQueryString, type ActivityChip, type ActivityQuery } from "@/lib/audit/activity-query";
import {
  changeLines,
  describeActor,
  describeEvent,
  describeRow,
  detailLines,
  restaurantLabel,
  roleLabel,
  securityReason,
  securityResult,
  type AmountTone,
} from "@/lib/audit/describe";
import { AUDIT_GROUPS, type AuditGroup } from "@/lib/audit/events";
import type { ActivityRow } from "@/lib/audit/query";
import { APP_TIME_ZONE, addZonedDays, zonedDayKey } from "@/lib/utils/timezone";

export type ActivityMode = "platform" | "restaurant";

const when = (at: string) =>
  new Date(at).toLocaleString("en-GB", { timeZone: APP_TIME_ZONE, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const timeOf = (at: string) => new Date(at).toLocaleTimeString("en-GB", { timeZone: APP_TIME_ZONE, hour: "2-digit", minute: "2-digit" });
const shortDay = (key: string) => new Date(`${key}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });

const pill = "inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm transition-colors";
const pillOff = "bg-background hover:bg-muted";
const field = "rounded-md border bg-background px-3 py-2 text-sm";

const AMOUNT_CLASS: Record<AmountTone, string> = {
  in: "text-emerald-700",
  out: "text-red-700",
  warn: "text-amber-700",
  plain: "text-foreground",
  muted: "text-[13px] font-normal text-muted-foreground",
};

// ----- The page -----------------------------------------------------------------------------------------------------

export function ActivityView({ activity, mode, basePath }: { activity: ActivityPage; mode: ActivityMode; basePath: string }) {
  const { query, rows, nextCursor, can, groups, options } = activity;
  const href = (qs: string) => (qs ? `${basePath}?${qs}` : basePath);
  const link = (overrides: Partial<ActivityQuery>) => href(activityQueryString(query, { ...overrides, cursor: "" }));
  const platform = mode === "platform";
  const security = query.tab === "security";
  const names: Record<string, string> = Object.fromEntries(options.map((o) => [o.id, o.name]));
  const chips = activityChips(query, platform ? { where: names } : { by: names });
  const filtered = chips.length > 0;
  const securityLabel = platform ? "Sign-ins and refusals" : "Sign-ins";
  const now = new Date();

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
              className={`-mb-px border-b-2 px-3 py-2.5 text-sm font-medium ${query.tab === t.tab ? "border-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
            >
              {t.label}
            </Link>
          ))}
        </nav>
      ) : null}

      <Filters
        query={query}
        now={now}
        link={link}
        basePath={basePath}
        platform={platform}
        security={security}
        groups={groups}
        options={options}
        names={names}
        filtered={filtered}
      />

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
        <Timeline rows={rows} platform={platform} now={now} />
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

// ----- Filters: a row of quick ranges, a row of what to show ------------------------------------------------------

function Filters({
  query,
  now,
  link,
  basePath,
  platform,
  security,
  groups,
  options,
  names,
  filtered,
}: {
  query: ActivityQuery;
  now: Date;
  link: (overrides: Partial<ActivityQuery>) => string;
  basePath: string;
  platform: boolean;
  security: boolean;
  groups: ActivityPage["groups"];
  options: ActivityPage["options"];
  names: Record<string, string>;
  filtered: boolean;
}) {
  const today = zonedDayKey(now);
  const sevenDaysAgo = zonedDayKey(addZonedDays(now, -6));
  const thirtyDaysAgo = zonedDayKey(addZonedDays(now, -DEFAULT_RANGE_DAYS));
  const isToday = !query.fromIsDefault && query.from === today && query.to === today;
  const isSeven = !query.fromIsDefault && query.from === sevenDaysAgo && !query.to;
  const isThirty = query.fromIsDefault && !query.to;
  const custom = !isToday && !isSeven && !isThirty;
  const customLabel = query.from && query.to ? (query.from === query.to ? shortDay(query.from) : `${shortDay(query.from)} – ${shortDay(query.to)}`) : query.from ? `From ${shortDay(query.from)}` : query.to ? `Until ${shortDay(query.to)}` : "Any date";

  const ranges = [
    { label: "Today", on: isToday, href: link({ from: today, to: today, fromIsDefault: false }) },
    { label: "Last 7 days", on: isSeven, href: link({ from: sevenDaysAgo, to: "", fromIsDefault: false }) },
    { label: "Last 30 days", on: isThirty, href: link({ from: thirtyDaysAgo, to: "", fromIsDefault: true }) },
  ];

  const whereValue = query.where === "platform" ? "The platform itself" : query.where !== "all" ? (names[query.where] ?? "Everywhere") : "Everywhere";
  const byValue = query.by === "team" ? "Tho Zawa Sho team" : query.by === "staff" ? "Restaurant staff" : query.by ? (names[query.by] ?? "Anyone") : "Anyone";
  const byItems = [
    { label: "Anyone", on: query.by === "", href: link({ by: "" }) },
    { label: "Tho Zawa Sho team", on: query.by === "team", href: link({ by: "team" }) },
    ...(platform ? [{ label: "Restaurant staff", on: query.by === "staff", href: link({ by: "staff" }) }] : []),
    ...(!platform ? options.map((o) => ({ label: o.name, on: query.by === o.id, href: link({ by: o.id }) })) : []),
  ];
  const whereItems = [
    { label: "Everywhere", on: query.where === "all", href: link({ where: "all" }) },
    { label: "The platform itself", on: query.where === "platform", href: link({ where: "platform" }) },
    ...options.map((o) => ({ label: o.name, on: query.where === o.id, href: link({ where: o.id }) })),
  ];

  const whenValue = custom ? customLabel : (ranges.find((r) => r.on)?.label ?? "Last 30 days");
  const groupValue = query.group && Object.hasOwn(AUDIT_GROUPS, query.group) ? AUDIT_GROUPS[query.group as AuditGroup] : "Everything";
  const groupItems = [
    { label: "Everything", on: query.group === "", href: link({ group: "" }) },
    ...groups.map((g) => ({ label: AUDIT_GROUPS[g], on: query.group === g, href: link({ group: g }) })),
  ];
  const resultItems = [
    { label: "Any result", value: "" },
    { label: "Succeeded", value: "success" },
    { label: "Failed", value: "failed" },
    { label: "Refused", value: "denied" },
  ].map((o) => ({ label: o.label, on: query.outcome === o.value, href: link({ outcome: o.value }) }));
  const resultValue = resultItems.find((o) => o.on)?.label ?? "Any result";

  // Dates that are not one of the quick ranges: a small form that sits under the list of ranges.
  const dateForm = (
    <form method="get" action={basePath} className="flex flex-col gap-3 border-t p-3">
      <p className="text-xs font-medium text-muted-foreground">Pick dates</p>
      {security ? <input type="hidden" name="tab" value="security" /> : null}
      {query.where !== "all" ? <input type="hidden" name="where" value={query.where} /> : null}
      {query.by ? <input type="hidden" name="by" value={query.by} /> : null}
      {query.group ? <input type="hidden" name="group" value={query.group} /> : null}
      {query.outcome ? <input type="hidden" name="outcome" value={query.outcome} /> : null}
      <label className="text-sm">
        <span className="mb-1 block font-medium">From</span>
        <input type="date" name="from" defaultValue={query.from} className={`${field} w-full`} />
      </label>
      <label className="text-sm">
        <span className="mb-1 block font-medium">To</span>
        <input type="date" name="to" defaultValue={query.to} className={`${field} w-full`} />
      </label>
      <button type="submit" className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90">
        Show these dates
      </button>
    </form>
  );

  // One removable chip per active filter, worded like its pill; the link drops just that filter.
  const chipLabel: Record<ActivityChip["key"], string> = {
    where: `Where: ${whereValue}`,
    by: `Done by: ${byValue}`,
    group: `What: ${groupValue}`,
    outcome: `Result: ${resultValue}`,
    range: `When: ${whenValue}`,
  };
  const chips = activityChips(query, platform ? { where: names } : { by: names });

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter activity">
        {security ? (
          <MenuFilter label="Result" value={resultValue} items={resultItems} changed={query.outcome !== ""} />
        ) : (
          <MenuFilter label="What" value={groupValue} items={groupItems} changed={query.group !== ""} />
        )}
        <MenuFilter label="When" value={whenValue} items={ranges} footer={dateForm} changed={!isThirty} wide />
        {platform ? <MenuFilter label="Where" value={whereValue} items={whereItems} changed={query.where !== "all"} /> : null}
        <MenuFilter label="Done by" value={byValue} items={byItems} changed={query.by !== ""} />
      </div>
      {filtered ? (
        <ul className="flex flex-wrap items-center gap-2" aria-label="Active filters">
          {chips.map((chip) => (
            <li key={chip.key}>
              <Link
                href={`${basePath}${chip.without ? `?${chip.without}` : ""}`}
                aria-label={`Remove filter ${chipLabel[chip.key]}`}
                className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-muted px-3 py-1 text-xs hover:bg-muted/70"
              >
                <span className="truncate">{chipLabel[chip.key]}</span>
                <X className="size-3 shrink-0" aria-hidden />
              </Link>
            </li>
          ))}
          <li>
            <Link href={basePath} className="text-sm underline">
              Clear filters
            </Link>
          </li>
        </ul>
      ) : null}
    </div>
  );
}

/**
 * A pill that opens a short list of links (no script: a native <details>). It is keyed by its value so it closes after a choice.
 * `changed` outlines it when it is not on its everyday setting, so the page shows at a glance what is filtered.
 */
function MenuFilter({
  label,
  value,
  items,
  footer,
  changed,
  wide,
}: {
  label: string;
  value: string;
  items: { label: string; on: boolean; href: string }[];
  footer?: ReactNode;
  changed?: boolean;
  wide?: boolean;
}) {
  return (
    <details key={value} name="activity-filter" className="group relative">
      <summary className={`${pill} ${changed ? "border-foreground" : ""} ${pillOff} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>
        <span className="text-muted-foreground">{label}:</span>
        <span className="max-w-[10rem] truncate font-medium">{value}</span>
        <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      {/* On a phone the panel is a sheet across the screen under the pill (a pill in the right half would push it off the edge);
          from sm up it drops down under its own pill. */}
      <div className={`fixed inset-x-3 z-20 mt-1.5 overflow-hidden rounded-xl border bg-background shadow-lg sm:absolute sm:inset-x-auto sm:left-0 sm:max-w-[calc(100vw-3rem)] ${wide ? "sm:w-72" : "sm:min-w-[14rem]"}`}>
        <ul className="max-h-72 overflow-y-auto p-1">
          {items.map((item) => (
            <li key={item.label}>
              <Link href={item.href} aria-current={item.on ? "true" : undefined} className={`flex items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm hover:bg-muted ${item.on ? "font-medium" : ""}`}>
                {item.label}
                {item.on ? <Check className="size-4" aria-hidden /> : null}
              </Link>
            </li>
          ))}
        </ul>
        {footer}
      </div>
    </details>
  );
}

// ----- The timeline -------------------------------------------------------------------------------------------------

function dayHeading(key: string, today: string, yesterday: string): string {
  const date = new Date(`${key}T00:00:00Z`);
  const full = date.toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
  if (key === today) return `Today · ${full}`;
  if (key === yesterday) return `Yesterday · ${full}`;
  return `${date.toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "long" })} · ${full}`;
}

function Timeline({ rows, platform, now }: { rows: ActivityRow[]; platform: boolean; now: Date }) {
  const today = zonedDayKey(now);
  const yesterday = zonedDayKey(addZonedDays(now, -1));
  const days: { key: string; rows: ActivityRow[] }[] = [];
  for (const row of rows) {
    const key = zonedDayKey(new Date(row.at));
    const last = days[days.length - 1];
    if (last && last.key === key) last.rows.push(row);
    else days.push({ key, rows: [row] });
  }
  return (
    <div className="space-y-7">
      {days.map((day) => (
        <section key={day.key} aria-label={dayHeading(day.key, today, yesterday)}>
          <h2 className="mb-2 text-sm font-medium">{dayHeading(day.key, today, yesterday)}</h2>
          <ul className="divide-y overflow-hidden rounded-lg border bg-background">
            {day.rows.map((row) => (
              <ActivityRowItem key={row.feedId} row={row} platform={platform} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

// One line of the log: the time, what happened and who did it, and (on the right) the figure that matters.
// No icons or colour blocks: the words and the amount carry it, and only money and refusals take a colour.
function ActivityRowItem({ row, platform }: { row: ActivityRow; platform: boolean }) {
  const head = describeRow(row);
  const changes = changeLines(row, true);
  const facts = detailLines(row, true);
  const expandable = changes.length > 0 || facts.length > 0 || !!row.requestId || (platform && !!row.actorRole);
  const subtitle = [platform ? restaurantLabel(row) : "", describeActor(row), head.note].filter(Boolean).join(" · ");

  // A grid, so a phone keeps the title wide: the amount drops under the title there, and sits on the right from `sm` up.
  const grid = "grid grid-cols-[2.75rem_minmax(0,1fr)_1rem] items-baseline gap-x-4 gap-y-1 px-4 py-3 sm:grid-cols-[2.75rem_minmax(0,1fr)_auto_1rem]";
  const summary = (
    <>
      <time dateTime={new Date(row.at).toISOString()} className="text-[13px] tabular-nums text-muted-foreground">
        {timeOf(row.at)}
      </time>
      <span className="min-w-0">
        <span className="block text-[15px] font-medium leading-snug">{head.title}</span>
        <span className="mt-0.5 block truncate text-[13px] text-muted-foreground">{subtitle}</span>
      </span>
      {row.outcome !== "success" || head.amount ? (
        <span className="col-start-2 flex items-center gap-2 sm:col-start-3 sm:row-start-1">
          {row.outcome !== "success" ? <Badge variant="secondary">{row.outcome === "denied" ? "Refused" : "Failed"}</Badge> : null}
          {head.amount ? <span className={`text-[15px] font-medium tabular-nums ${AMOUNT_CLASS[head.amount.tone]}`}>{head.amount.text}</span> : null}
        </span>
      ) : null}
    </>
  );
  const chevronCell = "col-start-3 row-start-1 size-4 self-center sm:col-start-4";

  if (!expandable) {
    return (
      <li className={grid}>
        {summary}
        <span className={chevronCell} aria-hidden />
      </li>
    );
  }
  return (
    <li>
      <details className="group">
        <summary className={`${grid} cursor-pointer list-none hover:bg-muted/40 [&::-webkit-details-marker]:hidden`}>
          {summary}
          <ChevronDown className={`${chevronCell} text-muted-foreground transition-transform group-open:rotate-180`} aria-hidden />
        </summary>
        <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-2 bg-muted/30 px-4 py-3 text-[13px] sm:pl-[4.75rem]">
          <dt className="text-muted-foreground">When</dt>
          <dd>{when(row.at)}</dd>
          {changes.map((c) => (
            <DetailRow key={c.field} label={c.field}>
              {c.from === null || c.from === "not set" ? (
                c.to
              ) : (
                <>
                  <del className="text-muted-foreground">{c.from}</del>
                  <span aria-hidden> → </span>
                  <span className="sr-only"> changed to </span>
                  {c.to}
                </>
              )}
            </DetailRow>
          ))}
          {facts.map((f) => (
            <DetailRow key={f.field} label={f.field}>
              {f.value}
            </DetailRow>
          ))}
          {platform && row.actorRole ? <DetailRow label="Role">{roleLabel(row.actorRole)}</DetailRow> : null}
          {row.requestId ? (
            <DetailRow label="Reference">
              <span className="select-all break-all font-mono text-xs text-muted-foreground">{row.requestId}</span>
            </DetailRow>
          ) : null}
        </dl>
      </details>
    </li>
  );
}

/** One label and its value in the opened row. */
function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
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
