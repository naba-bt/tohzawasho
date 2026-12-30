// app/owner-dashboard/guide/page.tsx
import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { Check, ConciergeBell, Play, ShoppingBag } from "lucide-react";
import PrintButton from "./print-button";
import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";
import { cn } from "@/lib/utils";
import { currentPlan } from "@/lib/auth/current-plan";
import { requirePlanForPage } from "@/lib/auth/page-guard";
import { takeawayEnabled } from "@/lib/billing/switches";

export const metadata: Metadata = { title: "Quick guide" };

// The one-page printed guide for the kitchen, the bar and the floor (plan 9.6), in the same words and colours as the
// screens (9.5 rule 7): the kitchen's Start and Ready buttons (StationScreen), the status chips on a table
// (TableStatusPills), Ready to serve, calls, requests and takeaway (the Orders page). On a screen it uses the page's
// whole width, kitchen (and the things for everyone) on the left and the floor on the right, two columns of about the
// same length; printed, the same two columns fit one A4 sheet.
// Printing hides everything but the guide, whatever the page around it is made of.
const PRINT_ONLY_THE_GUIDE = `
@media print {
  /* The hidden page around the guide still takes room: without this it prints a second, blank sheet. */
  html, body { height: 100% !important; overflow: hidden !important; }
  body * { visibility: hidden !important; }
  #staff-guide, #staff-guide * { visibility: visible !important; }
  #staff-guide { position: absolute; left: 0; top: 0; width: 100%; padding: 0 !important; font-size: 10.5pt; }
  @page { size: A4; margin: 12mm; }
}`;

// The chips a table card shows, in the same colours (TableStatusPills).
const CHIPS = [
  { text: "Not started", tone: "bg-status-idle-soft text-status-idle-ink", dot: "bg-status-idle-dot", meaning: "The kitchen has not begun it." },
  { text: "Preparing", tone: "bg-copper-100 text-copper-900", dot: "bg-primary", meaning: "Being made." },
  { text: "Ready to serve", tone: "bg-status-ready-soft text-status-ready-ink", dot: "bg-status-ready-dot", meaning: "Take it to the table." },
  { text: "Ready to pay", tone: "bg-status-pay-soft text-status-pay-ink", dot: "bg-status-pay-dot", meaning: "All served: the bill is next." },
];

/** On Basic: a part about something the plan does not have. */
const PremiumMark = () => <span className="ml-2 rounded-full bg-copper-100 px-2 py-0.5 align-middle font-sans text-xs font-semibold text-copper-900">Premium</span>;

function Section({ title, premium = false, children, className }: { title: string; premium?: boolean; children: ReactNode; className?: string }) {
  return (
    <section className={cn("break-inside-avoid", className)}>
      <h3 className="mb-2 font-heading text-base font-semibold print:mb-1">
        {title}
        {premium && <PremiumMark />}
      </h3>
      <div className="space-y-2 text-sm leading-relaxed text-muted-foreground print:space-y-1 print:text-[inherit] print:leading-snug">{children}</div>
    </section>
  );
}

// A button as it looks on the screen, to point at.
function ScreenButton({ className, children }: { className: string; children: ReactNode }) {
  return (
    <span className={cn("inline-flex h-10 min-w-[6.5rem] print:h-8 print:min-w-[5.5rem] shrink-0 items-center justify-center gap-1.5 rounded-lg px-4 text-sm font-semibold", className)}>
      {children}
    </span>
  );
}

function Column({ title, who, premium = false, children }: { title: string; who: string; premium?: boolean; children: ReactNode }) {
  return (
    <div className="space-y-6 print:space-y-3">
      <div className="border-b pb-2 print:pb-1">
        <h2 className="font-heading text-lg font-bold">
          {title}
          {premium && <PremiumMark />}
        </h2>
        <p className="text-sm text-muted-foreground">{who}</p>
      </div>
      {children}
    </div>
  );
}

export default async function GuidePage() {
  await requirePlanForPage("menu:view"); // in both plans; not after the subscription has ended
  const basic = (await currentPlan()) === "basic";
  return (
    <PageShell>
      <style>{PRINT_ONLY_THE_GUIDE}</style>
      <PageHeader
        className="print:hidden"
        title="Guide"
        description="One page for your staff. Print it and put it where they will see it."
        actions={<PrintButton />}
      />
      {basic && (
        <p className="max-w-prose text-pretty text-sm text-muted-foreground print:hidden">
          What is marked <strong className="text-foreground">Premium</strong> is not in your Basic plan.{" "}
          <Link href="/owner-dashboard/billing" className="font-medium text-primary-ink underline-offset-4 hover:underline">
            See your plan
          </Link>
        </p>
      )}

      <article
        id="staff-guide"
        className="rounded-2xl border bg-card p-5 text-foreground shadow-[0_1px_2px_rgba(60,40,20,0.05)] sm:p-8 print:rounded-none print:border-0 print:shadow-none"
      >
        <header className="mb-8 print:mb-5">
          <h2 className="font-heading text-xl font-bold sm:text-2xl">Toh Zawa Sho: quick guide</h2>
          <p className="text-sm text-muted-foreground">For the kitchen, the bar and the floor.</p>
        </header>

        <div className="grid gap-10 lg:grid-cols-2 lg:gap-14 print:grid-cols-2 print:gap-8">
          <Column title="Kitchen and bar" who="The station screen: new dishes, then Preparing, then Ready." premium={basic}>
            <Section title="Two buttons">
              <ul className="space-y-2">
                <li className="flex items-center gap-4 rounded-lg border p-3 print:p-2">
                  <ScreenButton className="bg-primary text-text">
                    <Play className="size-4" aria-hidden />
                    Start
                  </ScreenButton>
                  <span className="text-foreground">You are starting to make this dish.</span>
                </li>
                <li className="flex items-center gap-4 rounded-lg border p-3 print:p-2">
                  <ScreenButton className="bg-copper-900 text-white">
                    <Check className="size-4" aria-hidden />
                    Ready
                  </ScreenButton>
                  <span className="text-foreground">It is ready to go to the table.</span>
                </li>
              </ul>
              <p>
                Pressed the wrong one? Tap <strong className="text-foreground">Undo</strong>. It stays on the screen for
                5 seconds.
              </p>
              <p>
                You can also <strong className="text-foreground">drag a card</strong> by its dots, one column at a time.
                Forward does the same as Start or Ready. Back fixes a mistake found later: from Preparing to New, or from Ready
                to Preparing. On a tablet, hold your finger on it for a moment first. A card always keeps its place in the
                queue: the longest wait is at the top.
              </p>
              <p>
                The same dish for two tables shows as one <strong className="text-foreground">Bulk</strong> card: one
                Start and one Ready for all of them.
              </p>
            </Section>

            <Section title="The bell">
              <p>
                A new dish rings once and has a red <strong className="text-foreground">New</strong> badge. If more of a
                dish is ordered, its card says how many, like <strong className="text-foreground">+2 new</strong>. If nobody
                touches the screen, the bell rings again after a minute, and once more after two.
              </p>
            </Section>

            <Section title="A table was cancelled">
              <p>
                When the owner cancels a table&apos;s bill, a copper bar says{" "}
                <strong className="text-foreground">Stop making</strong> and lists its dishes. Tap{" "}
                <strong className="text-foreground">Got it</strong> once you have stopped.
              </p>
            </Section>
            <div className="border-b pb-2 pt-2 print:pb-1 print:pt-1">
              <h2 className="font-heading text-lg font-bold">Everyone</h2>
            </div>
            <Section title="No connection?">
              <p>A copper bar says so. The screen keeps trying, and catches up by itself when the connection is back.</p>
            </Section>
            <Section title="Put the app on your phone">
              <p>
                <strong className="text-foreground">Android (Chrome):</strong> the menu (three dots), then{" "}
                <strong className="text-foreground">Install app</strong>.{" "}
                <strong className="text-foreground">iPhone (Safari):</strong> <strong className="text-foreground">Share</strong>, then{" "}
                <strong className="text-foreground">Add to Home Screen</strong>. Sign in once and leave it open: the
                kitchen screen stays awake.
              </p>
            </Section>
          </Column>

          <Column title="The floor" who={basic ? "The Tables page." : "The Orders page: the owner and the waiters."}>
            <Section title="What the colours on a table mean" premium={basic}>
              <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 print:grid-cols-2">
                {CHIPS.map((c) => (
                  <li key={c.text} className="rounded-lg border p-3 print:p-2">
                    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold", c.tone)}>
                      <span className={cn("size-2 rounded-full", c.dot)} aria-hidden />
                      {c.text}
                    </span>
                    <p className="mt-1.5 text-foreground">{c.meaning}</p>
                  </li>
                ))}
              </ul>
            </Section>

            <Section title="Ready to serve" premium={basic}>
              <div className="flex items-center gap-4 rounded-lg border p-3 print:p-2">
                <ScreenButton className="bg-primary-strong text-white">Serve 2</ScreenButton>
                <span className="text-foreground">Tap it when you carry the dishes to the table.</span>
              </div>
              <p>
                The longest wait is at the top. Its edge turns amber after 5 minutes and red after 10.
              </p>
            </Section>

            <Section title="A table is calling">
              <p className="flex gap-2">
                <ConciergeBell className="mt-0.5 size-4 shrink-0 text-primary-ink" aria-hidden />
                <span>
                  It rings and shows at the top of {basic ? "Tables" : "Orders"}. Go to the table, then tap{" "}
                  <strong className="text-foreground">Done</strong>.
                </span>
              </p>
            </Section>

            <Section title="Guests ordering from their phones (owner)" premium={basic}>
              <p>
                A table&apos;s first order, and friends asking to join it, wait under{" "}
                <strong className="text-foreground">Requests</strong> until you tap{" "}
                <strong className="text-foreground">Accept</strong> or <strong className="text-foreground">Decline</strong>.
                They ring again every minute until answered.
              </p>
            </Section>

            {takeawayEnabled() && (
              <Section title="Takeaway" premium={basic}>
                <p className="flex gap-2">
                  <ShoppingBag className="mt-0.5 size-4 shrink-0 text-primary-ink" aria-hidden />
                  <span>
                    <strong className="text-foreground">New takeaway</strong> on Orders. When it shows{" "}
                    <strong className="text-foreground">Ready to collect</strong>, tap{" "}
                    <strong className="text-foreground">Hand over</strong> as the guest takes it.
                  </span>
                </p>
              </Section>
            )}

            <Section title="Out of a dish?">
              <p>
                Tell the owner. They mark it <strong className="text-foreground">Sold out</strong> on the Menu page, and
                guests see it straight away.
              </p>
            </Section>
          </Column>
        </div>

      </article>
    </PageShell>
  );
}
