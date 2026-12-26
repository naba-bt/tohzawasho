import { Phone } from "lucide-react";
import Image from "next/image";

import { CONTACT_QUESTIONS } from "@/components/landing/contact-questions";
import { ContactWays, OfficeHours } from "@/components/landing/contact-ways";
import css from "@/components/landing/landing.module.css";
import { H2, LastCall, LEAD, Questions, WRAP } from "@/components/landing/sections";
import { Button } from "@/components/ui/shadcn-button";
import { cn } from "@/lib/utils";

export default function ContactPage() {
  return (
    <main>
      {/* The ground is the picture's own wall, so the words and the picture stand in one room. */}
      <section
        data-ground="day"
        className="relative isolate min-h-[52rem] overflow-hidden bg-[#f6e7d3] side:min-h-[calc(max(40rem,100svh)+4rem)] short:min-h-[100svh] md:stacked:min-h-[60rem]"
      >
        <div className={css.counter}>
          <Image
            src="/landing/counter.webp"
            alt="A restaurant counter with a phone that is calling Toh Zawa Sho, a service bell, a notebook and a cup of tea."
            fill
            priority
            sizes="(min-width: 1024px) 110vw, 1500px"
            className="object-cover object-[84%_100%] side:object-[72%_100%]"
          />
        </div>
        <div className={cn(WRAP, "pt-28 stacked:pb-[19rem] stacked:text-center side:flex side:min-h-[calc(max(40rem,100svh)+4rem)] side:flex-col side:justify-center side:pb-[15.5rem] side:pt-24 short:min-h-0 short:pb-[12.5rem] short:pt-20")}>
          <h1
            className={cn(
              css.settle,
              "max-w-[12ch] text-balance text-[clamp(2.5rem,1.4rem+4.4vw,5.25rem)] font-medium leading-[1] tracking-[-0.04em] text-serve-strong stacked:mx-auto short:text-[clamp(1.875rem,4.8vw,2.5rem)]"
            )}
          >
            Talk to us about your restaurant
          </h1>
          <p className={cn(css.rise, LEAD, "mt-5 max-w-[40ch] stacked:mx-auto short:mt-3 sm:short:text-[0.9375rem] sm:short:leading-[1.4rem]")} style={{ animationDelay: "70ms" }}>
            Ask about the app, get help with your menu, or have us show you how it works.
          </p>
          <div className={cn(css.rise, "mt-7 flex flex-wrap gap-3 stacked:justify-center short:mt-4 short:gap-2")} style={{ animationDelay: "140ms" }}>
            <Button asChild className={cn(css.sweep, "h-12 rounded-full px-6 text-base md:h-12")}>
              <a href="tel:+97517991226">
                <Phone aria-hidden className="!size-[1.125rem]" strokeWidth={2} />
                Call +975 17991226
              </a>
            </Button>
            <Button asChild variant="outline" className="h-12 rounded-full border-transparent bg-white/80 px-6 text-base shadow-none hover:bg-white md:h-12">
              <a href="mailto:info@naba-tech.com">Send an email</a>
            </Button>
          </div>
          <OfficeHours className="mt-6" />
        </div>
      </section>

      <section className="relative z-10 -mt-8 rounded-t-[2rem] bg-[#f8f5f2] pt-16 sm:-mt-14 sm:rounded-t-[3.5rem] lg:pt-24">
        <div className={WRAP}>
          <h2 className={H2}>Three ways to reach us</h2>
          <div className="mt-10 lg:mt-14">
            <ContactWays />
          </div>
        </div>
      </section>

      <Questions items={CONTACT_QUESTIONS} />
      <LastCall />
    </main>
  );
}
