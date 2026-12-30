import { Coffee, Croissant, Laptop, Printer, Utensils, Wifi, Wine } from "lucide-react";
import Image from "next/image";

import { DevicePicture, PagePicture } from "@/components/landing/device-frames";
import { Ground } from "@/components/landing/grounds";
import css from "@/components/landing/landing.module.css";
import { OpenSign } from "@/components/landing/open-sign";
import { RoleScreens } from "@/components/landing/role-screens";
import { SCREENS } from "@/components/landing/screens";
import { H2, LastCall, LEAD, WRAP } from "@/components/landing/sections";
import { cn } from "@/lib/utils";

const CARD = cn(css.lift, "relative isolate flex flex-col overflow-hidden rounded-[1.75rem] p-7 sm:p-9");
const CARD_TITLE = "text-balance text-2xl font-medium leading-tight tracking-[-0.025em] sm:text-[1.75rem]";

/** The plan a card needs, in the same words as on the home page. A card without it is in both plans (lib/plans/features.ts). */
const InPremium = ({ className = "text-copper-800" }: { className?: string }) => (
  <p className={cn("mt-4 text-sm font-medium", className)}>Included in Premium</p>
);

const KINDS = [
  { icon: Utensils, name: "Restaurant" },
  { icon: Coffee, name: "Café" },
  { icon: Wine, name: "Bar" },
  { icon: Croissant, name: "Bakery" },
];

const NEEDS = [
  { icon: Laptop, title: "A screen you already have", text: "A phone, a tablet or a laptop. It opens in the browser, so there is nothing to install." },
  { icon: Wifi, title: "An internet connection", text: "Wi-Fi or mobile data, for your staff's screens and for your guests' phones." },
  { icon: Printer, title: "A printer, once", text: "For the QR cards on the tables. A print shop can do it from the file you download." },
];

export default function RestaurantsPage() {
  return (
    <main>
      <OpenSign />

      <section className="relative isolate z-10 overflow-hidden rounded-[2rem] bg-[#2b1a0f] py-20 text-white sm:rounded-[3.5rem] lg:py-28">
        <Ground tone="night" />
        <div className={WRAP}>
          <h2 className={`${H2} max-w-[16ch] !text-white`}>Each job gets its own screen</h2>
          <p className="mt-5 max-w-[56ch] text-balance text-base leading-relaxed text-copper-100 sm:text-lg">
            Give everyone an account with their job on it. They sign in and see that screen, and nothing they do not need.
            Staff accounts, their screens and the owner&apos;s sales figures come with Premium.
          </p>
          <RoleScreens />
        </div>
      </section>

      <section className="relative isolate overflow-hidden pb-12 pt-20 lg:pb-16 lg:pt-28">
        <Ground tone="mist" />
        <div className={WRAP}>
          <h2 className={`${H2} max-w-[18ch]`}>The bill, the takeaway counter and the cards on the table</h2>
          <div className="mt-12 grid gap-5 lg:grid-cols-12">
            <article className={cn(CARD, "bg-[#2b1a0f] text-white lg:col-span-7")}>
              <Ground tone="night" />
              <h3 className={CARD_TITLE}>Split one bill any way they ask</h3>
              <p className="mt-3 max-w-[48ch] text-balance leading-relaxed text-copper-100">
                Equally, by dish or by percentage. Each person can pay a different way, and the shares always add up to the bill.
              </p>
              <InPremium className="text-copper-200" />
              <div className="-mb-[16%] mt-8" data-zoom>
                <DevicePicture kind="tablet" screen={SCREENS.split} />
              </div>
            </article>

            <article className={cn(CARD, "bg-[#f0dfcf] text-serve-strong lg:col-span-5")}>
              <h3 className={CARD_TITLE}>QR cards in your own colours</h3>
              <p className="mt-3 max-w-[44ch] text-balance leading-relaxed text-serve">
                Pick the colours and fonts, then print one card for each table.
              </p>
              <div className="relative mx-auto mt-8 w-[74%] max-w-[20rem] flex-1 lg:w-[80%]" data-zoom>
                <Image
                  src={SCREENS.qrCard.src}
                  width={SCREENS.qrCard.width}
                  height={SCREENS.qrCard.height}
                  alt={SCREENS.qrCard.alt}
                  sizes="340px"
                  className="h-auto w-full rounded-md shadow-[0_28px_48px_-20px_rgb(70_41_15/0.6)] lg:absolute lg:top-0"
                />
              </div>
            </article>

            <article className={cn(CARD, "bg-[#f0dfcf] text-serve-strong lg:col-span-5")}>
              <h3 className={CARD_TITLE}>Know who works for you</h3>
              <p className="mt-3 max-w-[44ch] text-balance leading-relaxed text-serve">
                Make an account for each waiter, cook and bartender. Remove it the day they leave.
              </p>
              <InPremium />
              <div className="-mb-[12%] -mr-[42%] mt-8 sm:-mr-[24%] lg:-mr-[46%]" data-zoom>
                <PagePicture screen={SCREENS.staff} sizes="(min-width: 1024px) 700px, 120vw" />
              </div>
            </article>

            <article className={cn(CARD, "bg-white text-serve-strong lg:col-span-7")}>
              <h3 className={CARD_TITLE}>Takeaway orders in the same list</h3>
              <p className="mt-3 max-w-[50ch] text-balance leading-relaxed text-serve">
                Take the order at the counter or on the phone, add the packaging, and the kitchen gets it with the others.
              </p>
              <InPremium />
              <div className="-mb-[16%] mt-8" data-zoom>
                <DevicePicture kind="tablet" screen={SCREENS.takeaway} />
              </div>
            </article>
          </div>
        </div>
      </section>

      <section className="relative isolate py-12 lg:py-16">
        <Ground tone="mist" />
        <div className={`${WRAP} grid gap-10 lg:grid-cols-12 lg:gap-10`}>
          <div className="lg:col-span-5">
            <h2 className={H2}>What do you run?</h2>
            <p className={`${LEAD} mt-5 max-w-[38ch]`}>
              You choose it when you set up. Two at once, such as a café and a bar, is fine too. The menu, the orders and the bill
              work the same way in all of them.
            </p>
          </div>
          <ul className="border-t border-serve-strong/10 lg:col-span-7">
            {KINDS.map(({ icon: Icon, name }) => (
              <li
                key={name}
                className="flex items-center justify-between border-b border-serve-strong/10 py-6 text-[clamp(1.75rem,1.2rem+1.9vw,2.75rem)] font-medium leading-none tracking-[-0.035em] text-serve-strong font-heading lg:py-8"
              >
                {name}
                <Icon aria-hidden className="size-7 text-copper-700 lg:size-8" strokeWidth={1.5} />
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section id="needs" className="relative isolate scroll-mt-10 overflow-hidden pb-16 pt-12 lg:pb-20 lg:pt-16">
        <Ground tone="mist" />
        <div className={WRAP}>
          <h2 className={`${H2} max-w-[18ch]`}>What you need in the restaurant</h2>
          <ul className="mt-12 grid gap-10 md:grid-cols-3 md:gap-8">
            {NEEDS.map(({ icon: Icon, title, text }) => (
              <li key={title} className="border-t border-serve-strong/10 pt-7">
                <Icon aria-hidden className="size-8 text-copper-700" strokeWidth={1.5} />
                <h3 className="mt-5 text-balance text-xl font-medium tracking-[-0.015em] text-serve-strong">{title}</h3>
                <p className="mt-2 max-w-[40ch] text-balance leading-relaxed text-serve">{text}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <LastCall />
    </main>
  );
}
