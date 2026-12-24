"use client";

// One thing a table is asking, as a card: the table, what it asks, how long it has waited, and the answer buttons. Shared by
// the Requests column on Orders (TableRequests) and the Waiter calls panel on Tables, so both look the same.

import { Elapsed } from "@/components/ui/elapsed";
import { cn } from "@/lib/utils";
import { waitTone } from "./helpers";

// Each kind of request has its own chip colour so the column can be read at a glance.
const TAG_TONE: Record<string, string> = {
  "First order": "bg-copper-100 text-copper-900",
  "Large order": "bg-status-pay-soft text-status-pay-ink",
  "Continue the tab": "bg-status-pay-soft text-status-pay-ink",
  "Wants to join": "bg-status-idle-soft text-status-idle-ink",
  "Calling a waiter": "bg-status-late-soft text-status-late-ink",
};

export function RequestCard({
  id,
  fresh,
  onTap,
  title,
  tag,
  who,
  age,
  ends,
  now,
  row = false,
  children,
}: {
  id: string;
  /** A row in the Requests panel (Orders) or the Waiter calls panel (Tables) rather than a card of its own. */
  row?: boolean;
  /** Not tapped yet: its alarm is still repeating. */
  fresh: boolean;
  onTap: (id: string) => void;
  title: string;
  tag: string;
  /** Who is asking, when the owner may see it: "Karma", "Dawa (Guest 2)". */
  who?: string;
  age: string;
  ends: string;
  now: number;
  children: React.ReactNode;
}) {
  const tone = waitTone(age, ends, now);
  return (
    <article
      onClick={() => onTap(id)}
      // Reaching the card with the keyboard (Tab onto one of its buttons) counts as seeing it, as a tap does.
      onFocus={() => fresh && onTap(id)}
      className={cn(
        // A white card. In the panel the cards sit on its grey, each with a soft shadow, so they stand apart without lines
        // between them.
        row
          ? "rounded-xl bg-background p-4 shadow-sm ring-1 ring-black/[0.04]"
          : "rounded-xl border border-border/70 bg-background p-4 shadow-sm",
      )}
    >
      {/* Every kind the same way: the table and, on the right, what it is asking; under them who is asking and how long they
          have waited. What they want and the answer buttons follow. */}
      <header className="flex items-center justify-between gap-3">
        <span className="min-w-0 truncate text-base font-semibold">
          {title}
          {fresh && <span className="sr-only"> (new)</span>}
        </span>
        <span className={cn("shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium", TAG_TONE[tag] ?? "bg-copper-100 text-copper-900")}>{tag}</span>
      </header>
      <p className="mb-3 mt-1 flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
        {who && (
          <>
            <span className="truncate font-medium text-foreground">{who}</span>
            <span aria-hidden="true">·</span>
          </>
        )}
        {/* How long the guest has waited: the text turns amber, then red, as the request nears the end of
            its time (it then drops by itself, and the guest is told). Coloured text only, no pill, so the card stays quiet. */}
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-semibold tabular-nums",
            tone === "late" ? "text-status-late-ink" : tone === "warn" ? "text-status-pay-ink" : "",
          )}
        >
          <span className="sr-only">Waiting </span>
          <Elapsed since={age} />
        </span>
      </p>
      <div className={cn("flex flex-wrap items-center gap-x-2", row ? "gap-y-3" : "gap-y-4")}>{children}</div>
    </article>
  );
}

// Nothing to answer (or nothing loaded yet): an icon, what it means and what will appear. On a wide screen it is a dashed
// panel that fills the column; on a narrow one it is a short block inside the bar.
export function RequestsEmpty({
  column,
  icon: Icon,
  title,
  detail,
}: {
  column: boolean;
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  title: string;
  detail?: string;
}) {
  return (
    <div
      role="status"
      className={cn(
        "px-6 text-center",
        // On a wide screen the panel runs to the bottom of the screen (useFillToBottom) and the message sits in its
        // middle. Below 1280px the bar's own line says it instead.
        column ? "max-xl:hidden xl:flex xl:flex-1 xl:flex-col xl:justify-center xl:py-14" : "py-8",
      )}
    >
      <div className="flex flex-col items-center gap-1">
        <span className="mb-2 flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Icon className="size-5" aria-hidden={true} />
        </span>
        <p className="text-sm font-medium text-foreground">{title}</p>
        {detail && <p className="max-w-[16rem] text-sm text-muted-foreground">{detail}</p>}
      </div>
    </div>
  );
}
