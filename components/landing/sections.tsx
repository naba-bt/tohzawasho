import Image from "next/image";
import Link from "next/link";

import { Button } from "@/components/ui/shadcn-button";
import { cn } from "@/lib/utils";
import { PagePicture } from "./device-frames";
import { Ground } from "./grounds";
import css from "./landing.module.css";
import { SCREENS } from "./screens";

export const WRAP = "mx-auto max-w-[82.5rem] px-5 sm:px-8";
export const H2 =
  "text-balance text-[clamp(2rem,1.4rem+2.4vw,3.25rem)] font-medium leading-[1.08] tracking-[-0.03em] text-serve-strong";
export const LEAD = "text-balance text-base leading-relaxed text-serve sm:text-lg";

const FIGURES = [
  { title: "What came in", text: "Revenue for the day, the week, the month or any dates you pick, split into cash and bank app." },
  { title: "What sells", text: "Your best sellers, food and drinks apart, so you know what to keep on the menu." },
  { title: "When you are busy", text: "The busiest hour, so you know when to have more people on the floor." },
];

export function DayInNumbers() {
  return (
    <section className="relative isolate -mt-px overflow-hidden rounded-b-[2rem] bg-[#2b1a0f] py-20 text-white sm:rounded-b-[3.5rem] lg:py-28">
      <Ground tone="night" className={css.lowLamp} />
      <div className={WRAP}>
        <div>
          <h2 className={`${H2} max-w-[22ch] !text-white`}>See how the restaurant did without counting receipts</h2>
          <p className="mt-4 text-balance text-sm font-medium text-copper-200">
            Included in Premium. The sales in this picture are samples.
          </p>
          <PagePicture screen={SCREENS.dashboard} sizes="(min-width: 1320px) 1256px, 92vw" className="mt-10" />
          <dl className="mt-10 grid gap-8 md:grid-cols-3 md:gap-10">
            {FIGURES.map((f) => (
              <div key={f.title}>
                <dt className="font-heading text-xl font-medium tracking-[-0.015em]">{f.title}</dt>
                <dd className="mt-2 max-w-[42ch] text-balance leading-relaxed text-copper-100">{f.text}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </section>
  );
}

const START = [
  { title: "Register", text: "Give us your restaurant's name, your contact details and a copy of your business licence." },
  { title: "We check it", text: "We look at each registration ourselves, and email you when yours is approved." },
  { title: "Set up your menu", text: "Add your categories, dishes and tables. A guide inside the app takes you through it." },
  { title: "Print the cards", text: "Download the QR cards, put one on each table, and you are open." },
];

export function HowToStart() {
  return (
    <section id="start" className="relative isolate scroll-mt-8 overflow-hidden py-16 lg:py-24">
      <Ground tone="mist" />
      <div className={WRAP}>
        <h2 className={H2}>How to start</h2>
        <ol className="mt-12 grid gap-10 sm:grid-cols-2 lg:grid-cols-4 lg:gap-8">
          {START.map((s, i) => (
            <li key={s.title}>
              <span aria-hidden className="font-heading text-5xl font-medium leading-none tracking-[-0.04em] text-copper-700">
                {i + 1}
              </span>
              <h3 className="mt-4 text-xl font-medium tracking-[-0.015em] text-serve-strong">{s.title}</h3>
              <p className="mt-2 max-w-[38ch] text-balance leading-relaxed text-serve">{s.text}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

export interface Question {
  q: string;
  a: string;
}

const QUESTIONS: Question[] = [
  {
    q: "Do my guests need to install an app?",
    a: "No. The QR card opens your menu in the phone's own browser. To order, a guest only types a name.",
  },
  {
    q: "Do I need to buy special equipment?",
    a: "No. It runs in the browser of a phone, tablet or laptop. You need a printer for the QR cards, or a print shop.",
  },
  {
    q: "Can guests pay on their phone through Toh Zawa Sho?",
    a: "No. Guests pay you as they do now, in cash or with their bank app. Your staff record the payment, and the money never passes through us.",
  },
  {
    q: "Does it work without internet?",
    a: "No. Your guests' phones and your staff's screens both need a connection, on Wi-Fi or mobile data.",
  },
  {
    q: "What do I need to register?",
    a: "Your business licence, an email address and a phone number. We approve each restaurant before it opens.",
  },
];

export function Questions({ items = QUESTIONS }: { items?: Question[] }) {
  return (
    <section id="questions" className="relative isolate scroll-mt-8 overflow-hidden py-16 lg:py-24">
      <Ground tone="mist" />
      <div className={WRAP}>
        <div className="grid gap-8 lg:grid-cols-12 lg:gap-10">
          <h2 className={`${H2} lg:col-span-4`}>Common questions</h2>
          <div className="lg:col-span-8">
            {items.map(({ q, a }) => (
              <details key={q} className={cn(css.question, "group border-b border-serve-strong/10 first:border-t")}>
                <summary className="flex min-h-16 cursor-pointer list-none items-center justify-between gap-6 text-balance rounded-sm py-4 text-lg font-medium text-serve-strong hover:text-copper-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                  {q}
                  <span aria-hidden className="relative size-9 shrink-0 rounded-full bg-serve-strong/[0.06] transition-colors duration-200 group-open:bg-copper-100">
                    <span className="absolute left-1/2 top-1/2 h-[1.5px] w-3 -translate-x-1/2 -translate-y-1/2 bg-current" />
                    <span className="absolute left-1/2 top-1/2 h-3 w-[1.5px] -translate-x-1/2 -translate-y-1/2 bg-current transition-transform duration-200 group-open:scale-y-0" />
                  </span>
                </summary>
                <p className="max-w-[65ch] text-balance pb-6 leading-relaxed text-serve">{a}</p>
              </details>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

/** The last word of a page: an invitation, above a room where every table already has its card. */
export function LastCall() {
  return (
    <section className="pb-6 pt-8 lg:pb-8 lg:pt-12">
      <div className={WRAP}>
        <div
          className={cn(
            css.dusk,
            "relative isolate flex min-h-[35rem] flex-col items-center overflow-hidden rounded-[2rem] px-5 pt-14 text-center sm:min-h-[38rem] sm:rounded-[2.75rem] sm:pt-16 lg:min-h-[clamp(40rem,84svh,46rem)] lg:pt-[clamp(3.25rem,8.5svh,5.5rem)]"
          )}
        >
          <h2 className="max-w-[13ch] text-balance text-[clamp(2.5rem,1.4rem+3.6vw,4.5rem)] font-medium leading-[1.02] tracking-[-0.04em] text-serve-strong sm:max-w-[16ch] lg:max-w-none">
            Put your menu on every table
          </h2>
          <div className="mt-7 flex flex-wrap justify-center gap-3">
            <Button asChild className="h-12 rounded-full px-6 text-base md:h-12">
              <Link href="/signup">Register your restaurant</Link>
            </Button>
            <Button asChild variant="outline" className="h-12 rounded-full border-transparent bg-white/90 px-6 text-base shadow-none hover:bg-white md:h-12">
              <a href="tel:+97517991226">Call +975 17991226</a>
            </Button>
          </div>
          <div className={css.room}>
            <Image
              src="/landing/dining-room.webp"
              alt="A small sunlit dining room. A QR card with its own number stands on every table, and the one in front is laid with momo and tea."
              fill
              sizes="(min-width: 640px) 1600px, 1000px"
              className="object-cover object-bottom"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
