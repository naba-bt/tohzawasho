import Image from "next/image";
import Link from "next/link";

import { Button } from "@/components/ui/shadcn-button";
import { DeviceFrame, DevicePicture, PagePicture } from "./device-frames";
import { Recording, RecordingVideo } from "./recording";
import { CLIPS, SCREENS } from "./screens";

const WRAP = "mx-auto max-w-[1320px] px-5 sm:px-8";
const H2 =
  "text-balance text-[clamp(2rem,1.4rem+2.4vw,3.25rem)] font-bold leading-[1.08] tracking-[-0.03em] text-serve-strong";
const LEAD = "text-pretty text-base leading-relaxed text-serve sm:text-lg";

function PremiumNote({ children }: { children: React.ReactNode }) {
  return <p className="mt-4 text-sm font-medium text-copper-800">{children}</p>;
}

export function CallAWaiter() {
  return (
    <section className="overflow-hidden bg-white py-20 lg:py-32">
      <div className={`${WRAP} grid items-center gap-12 lg:grid-cols-12`}>
        <div className="lg:col-span-4">
          <h2 className={H2}>Guests call a waiter with one tap</h2>
          <p className={`${LEAD} mt-5`}>
            The table number shows up on your staff screen with a bell. Someone goes over, taps Done, and the call is closed.
          </p>
          <PremiumNote>In both plans. This recording shows the Premium Orders page; on Basic, calls ring on the Tables page.</PremiumNote>
        </div>
        <Recording label="the waiter call" className="lg:col-span-8">
          <div className="relative pb-[9%] pl-[9%]">
            <DeviceFrame kind="tablet">
              <RecordingVideo clip={CLIPS.callStaff} />
            </DeviceFrame>
            <DeviceFrame kind="phone" className="absolute bottom-0 left-0 w-[25%]">
              <RecordingVideo clip={CLIPS.callGuest} />
            </DeviceFrame>
          </div>
        </Recording>
      </div>
    </section>
  );
}

export function KitchenAndBar() {
  return (
    <section className="bg-copper-50 py-20 lg:py-32">
      <div className={WRAP}>
        <div className="grid gap-5 lg:grid-cols-12 lg:items-end lg:gap-10">
          <h2 className={`${H2} lg:col-span-7`}>The kitchen works from one screen</h2>
          <div className="lg:col-span-5">
            <p className={LEAD}>
              New dishes ring a bell and show how long they have waited. The same dish for two tables is grouped, so it can go in
              one pan.
            </p>
            <PremiumNote>Included in Premium</PremiumNote>
          </div>
        </div>
        <div className="mt-12 grid gap-10 lg:grid-cols-12 lg:items-end">
          <Recording label="the kitchen recording" className="lg:col-span-8">
            <DeviceFrame kind="tablet">
              <RecordingVideo clip={CLIPS.kitchen} />
            </DeviceFrame>
          </Recording>
          <div className="lg:col-span-4 lg:pb-[3.75rem]">
            <h3 className="text-2xl font-bold tracking-[-0.02em] text-serve-strong">Drinks go to the bar</h3>
            <p className="mb-6 mt-2 max-w-[36ch] text-pretty leading-relaxed text-serve">
              If your bar works apart from the kitchen, it gets its own screen with only the drinks on it.
            </p>
            <DevicePicture kind="tablet" screen={SCREENS.bar} />
          </div>
        </div>
      </div>
    </section>
  );
}

export function MenuAndTables() {
  return (
    <section className="overflow-hidden bg-white py-20 lg:py-32">
      <div className={WRAP}>
        <h2 className={`${H2} max-w-[20ch]`}>Change your menu once, and every table has it</h2>
        <p className={`${LEAD} mt-5 max-w-[60ch]`}>
          Add a dish with its photo, sizes and price. Out of trout tonight? Tap Sold out and nobody can order it. There is nothing
          to print again.
        </p>
        <Recording label="the guest's recording" className="mt-12" buttonClassName="lg:float-right">
          <div className="relative lg:pr-[14%]">
            <PagePicture screen={SCREENS.menuSetup} sizes="(min-width: 1320px) 1080px, 90vw" />
            <DeviceFrame
              kind="phone"
              className="relative mx-auto -mt-16 w-[62%] max-w-[15rem] sm:absolute sm:-bottom-6 sm:right-4 sm:mt-0 sm:w-[24%] sm:max-w-none lg:right-0"
            >
              <RecordingVideo clip={CLIPS.guest} />
            </DeviceFrame>
          </div>
        </Recording>

        <div className="mt-20 grid clear-both gap-14 lg:mt-28 lg:grid-cols-12 lg:items-center lg:gap-10">
          <div className="flex justify-center lg:col-span-5">
            <Image
              src={SCREENS.qrCard.src}
              width={SCREENS.qrCard.width}
              height={SCREENS.qrCard.height}
              alt={SCREENS.qrCard.alt}
              sizes="(min-width: 1024px) 340px, 70vw"
              className="h-auto w-[70%] max-w-[340px] rounded-md border border-copper-200 shadow-[0_24px_48px_-20px_rgb(70_41_15/0.45)]"
            />
          </div>
          <div className="order-first lg:order-none lg:col-span-7">
            <h3 className="text-balance text-3xl font-bold tracking-[-0.025em] text-serve-strong">A printed card for each table</h3>
            <p className="mt-3 max-w-[58ch] text-pretty leading-relaxed text-serve">
              Add your tables, choose the colours and fonts of the card, and download them all to print at A6. If a card is lost or
              copied, give that table a new code and the old one stops working.
            </p>
            <PagePicture screen={SCREENS.tables} sizes="(min-width: 1320px) 740px, 90vw" className="mt-8" />
          </div>
        </div>
      </div>
    </section>
  );
}

const FIGURES = [
  { title: "What came in", text: "Revenue for the day, the week, the month or any dates you pick, split into cash and bank app." },
  { title: "What sells", text: "Your best sellers, food and drinks apart, so you know what to keep on the menu." },
  { title: "When you are busy", text: "The busiest hour, so you know when to have more people on the floor." },
];

export function DayInNumbers() {
  return (
    <section className="bg-white pb-20 lg:pb-32">
      <div className={WRAP}>
        <div className="border-t border-copper-200 pt-20 lg:pt-28">
          <h2 className={`${H2} max-w-[22ch]`}>See how the restaurant did without counting receipts</h2>
          <PremiumNote>Included in Premium. The sales in this picture are samples.</PremiumNote>
          <PagePicture screen={SCREENS.dashboard} sizes="(min-width: 1320px) 1256px, 92vw" className="mt-10" />
          <dl className="mt-10 grid gap-8 md:grid-cols-3 md:gap-10">
            {FIGURES.map((f) => (
              <div key={f.title}>
                <dt className="font-heading text-xl font-bold tracking-[-0.015em] text-serve-strong">{f.title}</dt>
                <dd className="mt-2 max-w-[42ch] text-pretty leading-relaxed text-serve">{f.text}</dd>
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
    <section className="bg-white py-20 lg:py-32">
      <div className={WRAP}>
        <h2 className={H2}>How to start</h2>
        <ol className="mt-12 grid gap-10 sm:grid-cols-2 lg:grid-cols-4 lg:gap-8">
          {START.map((s, i) => (
            <li key={s.title}>
              <span aria-hidden className="font-heading text-5xl font-bold leading-none tracking-[-0.04em] text-copper-700">
                {i + 1}
              </span>
              <h3 className="mt-4 text-xl font-bold tracking-[-0.015em] text-serve-strong">{s.title}</h3>
              <p className="mt-2 max-w-[38ch] text-pretty leading-relaxed text-serve">{s.text}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

const QUESTIONS = [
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

export function Questions() {
  return (
    <section className="bg-white pb-20 lg:pb-32">
      <div className={WRAP}>
        <div className="grid gap-8 border-t border-copper-200 pt-16 lg:grid-cols-12 lg:gap-10 lg:pt-24">
          <h2 className={`${H2} lg:col-span-4`}>Common questions</h2>
          <div className="lg:col-span-8">
            {QUESTIONS.map(({ q, a }) => (
              <details key={q} className="group border-b border-copper-200 first:border-t">
                <summary className="flex min-h-16 cursor-pointer list-none items-center justify-between gap-6 rounded-sm py-4 text-lg font-semibold text-serve-strong hover:text-copper-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                  {q}
                  <span aria-hidden className="relative size-4 shrink-0 text-copper-700">
                    <span className="absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 bg-current" />
                    <span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-current transition-transform duration-200 group-open:scale-y-0" />
                  </span>
                </summary>
                <p className="max-w-[65ch] text-pretty pb-6 leading-relaxed text-serve">{a}</p>
              </details>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

export function LastCall() {
  return (
    <section className="bg-copper-950 py-20 text-white lg:py-28">
      <div className={`${WRAP} flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between`}>
        <h2 className="max-w-[18ch] text-balance text-[clamp(2.25rem,1.4rem+3.2vw,4rem)] font-bold leading-[1.05] tracking-[-0.035em]">
          Put your menu on every table
        </h2>
        <div className="flex shrink-0 flex-wrap gap-3">
          <Button
            asChild
            className="h-12 bg-white px-6 text-base text-copper-900 hover:bg-copper-100 focus-visible:ring-white focus-visible:ring-offset-copper-950 md:h-12"
          >
            <Link href="/signup">Register your restaurant</Link>
          </Button>
          <Button
            asChild
            variant="outline"
            className="h-12 border-copper-200 bg-transparent px-6 text-base text-white hover:bg-copper-900 hover:text-white focus-visible:ring-white focus-visible:ring-offset-copper-950 md:h-12"
          >
            <a href="tel:+97517991226">Call +975 17991226</a>
          </Button>
        </div>
      </div>
    </section>
  );
}
