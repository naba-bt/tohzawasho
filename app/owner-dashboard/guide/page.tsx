// app/owner-dashboard/guide/page.tsx
import type { Metadata } from "next";
import { Check, CheckCheck, Play } from "lucide-react";
import PrintButton from "./print-button";
import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";

export const metadata: Metadata = { title: "Quick guide" };

// The one-page printed guide for the counter and the kitchen (plan 9.6). The same words as the screens (9.5
// rule 7). Printing hides everything but the guide, whatever the page around it is made of.
const PRINT_ONLY_THE_GUIDE = `
@media print {
  body * { visibility: hidden !important; }
  #staff-guide, #staff-guide * { visibility: visible !important; }
  #staff-guide { position: absolute; left: 0; top: 0; width: 100%; padding: 0 !important; }
  @page { size: A4; margin: 14mm; }
}`;

const COLOURS = [
  { name: "Grey", swatch: "bg-stone-400", meaning: "Nothing to do." },
  { name: "Brown", swatch: "bg-copper-900", meaning: "Fine." },
  { name: "Copper", swatch: "bg-primary", meaning: "Needs you." },
];

const BUTTONS = [
  { name: "Start", Icon: Play, colour: "bg-primary text-text", where: "Kitchen and bar", meaning: "You are starting to make this dish." },
  { name: "Ready", Icon: Check, colour: "bg-copper-900 text-white", where: "Kitchen and bar", meaning: "It is ready to go to the table." },
  { name: "Served", Icon: CheckCheck, colour: "border-2 border-copper-200 bg-copper-50 text-primary-ink", where: "Table card (owner, waiter)", meaning: "It has reached the table." },
];

export default function GuidePage() {
  return (
    <PageShell narrow>
      <style>{PRINT_ONLY_THE_GUIDE}</style>
      <PageHeader
        className="print:hidden"
        title="Guide"
        description="One page. Print it and put it where your staff will see it."
        actions={<PrintButton />}
      />

      <article id="staff-guide" className="space-y-5 rounded-lg border bg-white p-5 text-gray-900 sm:p-8 print:border-0 print:p-0">
        <header>
          <h2 className="text-2xl font-bold sm:text-3xl">Toh Zawa Sho: quick guide</h2>
          <p className="text-gray-600">For the counter and the kitchen.</p>
        </header>

        <section>
          <h3 className="mb-2 text-xl font-semibold">Three colours</h3>
          <ul className="grid grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))] gap-3">
            {COLOURS.map((c) => (
              <li key={c.name} className="rounded-lg border p-3">
                <span className={`mb-2 block h-3 w-full rounded ${c.swatch}`} aria-hidden />
                <p className="text-lg font-semibold">{c.name}</p>
                <p>{c.meaning}</p>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h3 className="mb-2 text-xl font-semibold">Three buttons</h3>
          <ol className="space-y-2">
            {BUTTONS.map((b, i) => (
              <li key={b.name} className="flex items-center gap-4 rounded-lg border p-3">
                <span className="text-2xl font-bold text-gray-500">{i + 1}</span>
                <span className={`inline-flex min-w-32 items-center justify-center gap-2 rounded-lg px-4 py-3 text-lg font-semibold ${b.colour}`}>
                  <b.Icon className="h-5 w-5" aria-hidden />
                  {b.name}
                </span>
                <span>
                  <span className="block text-lg font-medium">{b.meaning}</span>
                  <span className="block text-sm text-gray-600">{b.where}</span>
                </span>
              </li>
            ))}
          </ol>
          <p className="mt-2">
            Pressed the wrong one? Tap <strong>Undo</strong>. It stays on the screen for 10 seconds.
          </p>
          <p className="mt-1">
            The same dish from two tables shows as one <strong>Bulk</strong> card: one Start and one Ready for all of
            them.
          </p>
        </section>

        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <h3 className="mb-1 text-xl font-semibold">The bell</h3>
            <p>
              A new order rings. <strong>Tap the order</strong>, or press <strong>Got it</strong>, to stop the bell.
              If nobody taps, it rings again every minute.
            </p>
          </div>
          <div>
            <h3 className="mb-1 text-xl font-semibold">Out of a dish?</h3>
            <p>
              Tell the owner. They mark it <strong>Sold out</strong> on the Menu page, and guests see it straight away.
            </p>
          </div>
          <div>
            <h3 className="mb-1 text-xl font-semibold">No connection?</h3>
            <p>
              A copper bar says so. The screen keeps trying, and catches up by itself when the connection is back.
            </p>
          </div>
          <div>
            <h3 className="mb-1 text-xl font-semibold">Practice first</h3>
            <p>
              Owner: Settings, then <strong>Practice table</strong>, then <strong>Try it</strong>. A pretend order for
              table TEST appears. Nothing is charged.
            </p>
          </div>
        </section>

        <section>
          <h3 className="mb-1 text-xl font-semibold">Put the app on your phone</h3>
          <ul className="list-disc space-y-1 pl-6">
            <li>
              <strong>Android (Chrome):</strong> open the screen, tap the menu (three dots), then{" "}
              <strong>Add to Home screen</strong> or <strong>Install app</strong>.
            </li>
            <li>
              <strong>iPhone (Safari):</strong> open the screen, tap <strong>Share</strong>, then{" "}
              <strong>Add to Home Screen</strong>.
            </li>
          </ul>
          <p className="mt-1">The screen stays awake while the app is open. Sign in once and leave it open on the shelf.</p>
        </section>
      </article>
    </PageShell>
  );
}
