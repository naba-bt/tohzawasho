// app/owner-dashboard/setup/page.tsx
import Link from "next/link";
import type { Metadata } from "next";
import PracticeCard from "../settings/practice-card";
import SeparateBarCard from "../settings/separate-bar-card";

export const metadata: Metadata = { title: "Set up" };

// The owner's first-time setup (plan 9.6): a few steps, in order, each one the real setting or action and not a
// copy of it. Everything else keeps its default. The plan's first step, "how a new table starts", comes with
// customer ordering: until an owner can switch that on there is nothing to choose, so it is not shown yet.
function Step({ number, title, children }: { number: number; title: string; children: React.ReactNode }) {
  return (
    <li className="space-y-3">
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground"
        >
          {number}
        </span>
        <h2 className="text-lg font-semibold">{title}</h2>
      </div>
      {children}
    </li>
  );
}

export default function SetupPage() {
  return (
    <div className="mx-auto max-w-2xl space-y-6 p-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Set up in 3 steps</h1>
        <p className="text-muted-foreground">
          Do them once, in this order. Everything else is already set to a sensible default.
        </p>
      </div>

      <ol className="space-y-8">
        <Step number={1} title="Does your restaurant have a separate bar?">
          <p className="text-sm text-muted-foreground">
            If drinks are made at a bar, they go to the bar screen. If not, leave it off: everything goes to the
            kitchen screen.
          </p>
          <SeparateBarCard />
        </Step>

        <Step number={2} title="Try it with a pretend order">
          <p className="text-sm text-muted-foreground">
            Press Try it, then use the kitchen (and bar) screen on a phone, the way your staff will. Nothing is charged.
          </p>
          <PracticeCard />
        </Step>

        <Step number={3} title="Print the guide and put the app on your phones">
          <p className="text-sm text-muted-foreground">
            One page for the counter and the kitchen: the three colours, the three buttons, the bell, and how to add
            the app to a phone&apos;s Home Screen.
          </p>
          <Link
            href="/owner-dashboard/guide"
            className="inline-flex h-12 items-center rounded-lg bg-primary px-6 text-sm font-semibold text-primary-foreground"
          >
            Open the guide
          </Link>
        </Step>
      </ol>
    </div>
  );
}
