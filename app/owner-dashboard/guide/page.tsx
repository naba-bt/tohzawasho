// app/owner-dashboard/guide/page.tsx
import type { Metadata } from "next";
import PrintButton from "./print-button";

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
  { name: "Grey", swatch: "bg-gray-400", meaning: "Nothing to do." },
  { name: "Green", swatch: "bg-green-600", meaning: "Fine." },
  { name: "Orange", swatch: "bg-orange-500", meaning: "Needs you." },
];

const BUTTONS = [
  { name: "Start", colour: "bg-orange-500", where: "Kitchen and bar", meaning: "You are starting to make this dish." },
  { name: "Ready", colour: "bg-green-600", where: "Kitchen and bar", meaning: "It is ready to go to the table." },
  { name: "Served", colour: "bg-gray-700", where: "Table card (owner, waiter)", meaning: "It has reached the table." },
];

export default function GuidePage() {
  return (
    <div className="mx-auto max-w-3xl space-y-4 p-6">
      <style>{PRINT_ONLY_THE_GUIDE}</style>
      <div className="flex items-center justify-between gap-3 print:hidden">
        <p className="text-sm text-muted-foreground">One page. Print it and put it where your staff will see it.</p>
        <PrintButton />
      </div>

      <article id="staff-guide" className="space-y-5 rounded-lg border bg-white p-8 text-gray-900 print:border-0 print:p-0">
        <header>
          <h1 className="text-3xl font-bold">Toh Zawa Sho: quick guide</h1>
          <p className="text-gray-600">For the counter and the kitchen.</p>
        </header>

        <section>
          <h2 className="mb-2 text-xl font-semibold">Three colours</h2>
          <ul className="grid grid-cols-3 gap-3">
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
          <h2 className="mb-2 text-xl font-semibold">Three buttons</h2>
          <ol className="space-y-2">
            {BUTTONS.map((b, i) => (
              <li key={b.name} className="flex items-center gap-4 rounded-lg border p-3">
                <span className="text-2xl font-bold text-gray-500">{i + 1}</span>
                <span className={`inline-block min-w-28 rounded-lg px-4 py-3 text-center text-lg font-semibold text-white ${b.colour}`}>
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

        <section className="grid grid-cols-2 gap-4">
          <div>
            <h2 className="mb-1 text-xl font-semibold">The bell</h2>
            <p>
              A new order rings. <strong>Tap the order</strong>, or press <strong>Got it</strong>, to stop the bell.
              If nobody taps, it rings again every minute.
            </p>
          </div>
          <div>
            <h2 className="mb-1 text-xl font-semibold">Out of a dish?</h2>
            <p>
              Tell the owner. They mark it <strong>Sold out</strong> in Menu Setup, and guests see it straight away.
            </p>
          </div>
          <div>
            <h2 className="mb-1 text-xl font-semibold">No connection?</h2>
            <p>
              An orange bar says so. The screen keeps trying, and catches up by itself when the connection is back.
            </p>
          </div>
          <div>
            <h2 className="mb-1 text-xl font-semibold">Practice first</h2>
            <p>
              Owner: Settings, then <strong>Practice table</strong>, then <strong>Try it</strong>. A pretend order for
              table TEST appears. Nothing is charged.
            </p>
          </div>
        </section>

        <section>
          <h2 className="mb-1 text-xl font-semibold">Put the app on your phone</h2>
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
    </div>
  );
}
