import Image from "next/image";
import Link from "next/link";

import { DevicePicture } from "@/components/landing/device-frames";
import { Ground } from "@/components/landing/grounds";
import css from "@/components/landing/landing.module.css";
import { LitWords } from "@/components/landing/lit-words";
import { SCREENS } from "@/components/landing/screens";
import { H2, LastCall, LEAD, WRAP } from "@/components/landing/sections";
import { Button } from "@/components/ui/shadcn-button";
import { cn } from "@/lib/utils";

const NAME = [
  { word: "Toh", means: "a meal" },
  { word: "Zawa", means: "to eat" },
  { word: "Sho", means: "come" },
];

const RULES = [
  {
    title: "Guests never install anything",
    text: "They point a camera at the card and the menu opens in the phone's own browser. To order, they type a name. That is all we ask.",
  },
  {
    title: "Your staff stay in charge",
    text: "A table's first order waits until someone on your team accepts it. The app helps the waiter. It does not replace one.",
  },
  {
    title: "The money goes to you",
    text: "Guests pay you in cash or with their bank app, as they do now. Your staff record it. The payment never passes through us.",
  },
  {
    title: "One price for the whole restaurant",
    text: "There are two plans, paid monthly or yearly. Add as many dishes, tables and QR cards as you like in either one: the price stays the same.",
  },
];

export default function AboutPage() {
  return (
    <main>
      <section className="relative isolate overflow-hidden side:flex side:min-h-[max(42rem,100svh)] side:items-center short:min-h-0">
        <Ground tone="day" />
        <div className={cn(WRAP, "relative z-10 w-full pt-28 stacked:text-center side:pb-24 short:pt-20")}>
          <div className="side:max-w-[43%] short:max-w-[46%]">
            <h1
              className={cn(
                css.settle,
                "text-[clamp(2.75rem,0.6rem+5vw,5.25rem)] font-medium leading-[1] tracking-[-0.04em] text-serve-strong stacked:text-balance short:text-[clamp(1.75rem,4.6vw,2.5rem)]"
              )}
            >
              <span className="whitespace-nowrap">Toh Zawa Sho</span> means “come and&nbsp;eat”
            </h1>
            <p className={cn(css.rise, LEAD, "mt-6 max-w-[46ch] stacked:mx-auto stacked:text-balance short:mt-3 sm:short:text-[0.9375rem] sm:short:leading-[1.4rem]")} style={{ animationDelay: "80ms" }}>
              It is Dzongkha, and it is how you call people to the table. We make software for restaurants that takes over from
              there: the menu, the order, the kitchen and the bill.
            </p>
            <dl
              className={cn(css.rise, "mt-9 flex divide-x divide-copper-500/45 stacked:justify-center short:mt-4")}
              style={{ animationDelay: "150ms" }}
            >
              {NAME.map(({ word, means }) => (
                <div key={word} className="px-5 side:first:pl-0 sm:px-7 sm:short:px-4 xl:px-9">
                  <dt className="font-heading text-2xl font-medium tracking-[-0.03em] text-copper-800 sm:text-[2rem] sm:short:text-2xl">{word}</dt>
                  <dd className="mt-1 text-base text-serve">{means}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
        <div className={css.feast}>
          <Image
            src="/landing/table.webp"
            width={1900}
            height={1900}
            priority
            sizes="(min-width: 1024px) 62vw, 120vw"
            alt="A round wooden table seen from above, laid for two with momo, ema datshi, red rice, cucumber and tea. On it lie a QR card and a phone that shows the menu."
          />
        </div>
      </section>

      <section className="relative isolate z-10 -mt-8 overflow-clip rounded-[2rem] bg-[#2b1a0f] py-20 text-white sm:-mt-14 sm:rounded-[3.5rem] lg:py-32">
        <Ground tone="night" />
        <div className={`${WRAP} pb-24 lg:pb-44 lg:pt-10`}>
          <LitWords className="max-w-[24ch] text-balance font-heading [word-spacing:0.08em] text-[clamp(2rem,1rem+4.4vw,5rem)] font-medium leading-[1.06] tracking-[-0.04em]">
            Good food is your work. Writing down the order, carrying it to the kitchen and adding up the bill can be ours.
          </LitWords>
        </div>
        <div className={`${WRAP} grid gap-14 lg:grid-cols-12 lg:gap-10`}>
          <div className="lg:col-span-5">
            <div className="lg:sticky lg:top-32">
              <h2 id="rules" className={`${H2} max-w-[13ch] scroll-mt-28 !text-white`}>Four rules we build the app by</h2>
              <div className="relative mt-12 w-full max-w-[25rem]">
                <Image
                  src={SCREENS.qrCard.src}
                  width={SCREENS.qrCard.width}
                  height={SCREENS.qrCard.height}
                  alt={SCREENS.qrCard.alt}
                  sizes="260px"
                  className="h-auto w-[62%] rounded-md shadow-[0_28px_56px_-16px_rgb(0_0_0/0.65)]"
                />
                <DevicePicture kind="phone" screen={SCREENS.guestMenu} className="absolute -bottom-10 right-0 w-[46%]" />
              </div>
            </div>
          </div>
          <ol className="mt-6 lg:col-span-7 lg:mt-0">
            {RULES.map((r) => (
              <li key={r.title} className="border-t border-copper-200/30 py-9 first:border-t-0 first:pt-0 lg:py-14">
                <h3 className="text-balance text-[clamp(1.625rem,1.2rem+1.8vw,2.75rem)] font-medium leading-[1.1] tracking-[-0.03em]">
                  {r.title}
                </h3>
                <p className="mt-4 max-w-[52ch] text-balance text-base leading-relaxed text-copper-100 sm:text-lg">{r.text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="relative isolate overflow-hidden py-20 lg:py-32">
        <Ground tone="mist" />
        <div className={`${WRAP} grid gap-12 lg:grid-cols-12 lg:items-center lg:gap-10`}>
          <div className="lg:col-span-5">
            <h2 className={H2}>Made by NabaTech</h2>
            <p className={`${LEAD} mt-5 max-w-[46ch]`}>
              We are a software company in Thimphu. We look at each new restaurant ourselves before it opens, and the number on
              this site is ours. Call it, or come and see us.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Button asChild className="h-12 rounded-full px-6 text-base md:h-12">
                <Link href="/contact">Contact us</Link>
              </Button>
              <Button asChild variant="outline" className="h-12 rounded-full border-transparent bg-white/75 px-6 shadow-none hover:bg-white text-base md:h-12">
                <Link href="/restaurants">See the restaurant screens</Link>
              </Button>
            </div>
          </div>
          <div className="relative pb-[8%] pr-[7%] lg:col-span-7">
            <DevicePicture kind="tablet" screen={SCREENS.kitchenReady} />
            <DevicePicture kind="phone" screen={SCREENS.guestStatus} className="absolute bottom-0 right-0 w-[24%]" />
          </div>
        </div>
      </section>

      <LastCall />
    </main>
  );
}
