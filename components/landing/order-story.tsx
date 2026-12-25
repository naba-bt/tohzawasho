"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/shadcn-button";
import { cn } from "@/lib/utils";
import { DevicePicture } from "./device-frames";
import { SCREENS } from "./screens";

const STEPS = [
  {
    title: "Scan the card on the table",
    text: "Each table has its own QR card. The guest points a phone camera at it and your menu opens for that table. There is no app to install and no account to make.",
  },
  {
    title: "Choose dishes and send the order",
    text: "Everyone at the table adds to one shared list, with photos, sizes and prices. They see the full total, then send it. A name is all you ask of them.",
  },
  {
    title: "Accept it, and the kitchen has it",
    text: "Your staff accept a table's first order, so you know someone is really sitting there. The dishes then appear on the kitchen screen, and drinks go to the bar.",
  },
  {
    title: "Tap Ready when the dish is done",
    text: "The cook taps Start, then Ready. The waiter sees what to carry and to which table, and the guest's phone says Ready too.",
  },
  {
    title: "Take the payment",
    text: "The bill is already added up, with your service charge and GST if you use them. Record cash or a bank app, for one person or split across the table.",
  },
];

/** Can this device take the 3D scene? If not, the page simply keeps its still pictures. */
function canRun3d(): boolean {
  const nav = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean; effectiveType?: string } };
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
  if (nav.connection?.saveData || /2g/.test(nav.connection?.effectiveType ?? "")) return false;
  if ((nav.deviceMemory ?? 8) < 3 || (nav.hardwareConcurrency ?? 8) < 4) return false;
  return true;
}

/** The still picture of a stop. It keeps its place (and its description) while the 3D scene is drawn over it. */
function Still({ stop }: { stop: number }) {
  switch (stop) {
    case 0:
      return (
        <>
          <DevicePicture kind="tablet" screen={SCREENS.ordersRequest} first className="absolute right-0 top-[8%] w-[84%]" />
          <DevicePicture kind="phone" screen={SCREENS.guestMenu} first className="absolute bottom-[2%] left-0 w-[27%]" />
        </>
      );
    case 1:
      return (
        <>
          <Image
            src={SCREENS.qrCard.src}
            width={SCREENS.qrCard.width}
            height={SCREENS.qrCard.height}
            alt={SCREENS.qrCard.alt}
            unoptimized
            className="absolute left-[6%] top-[4%] h-auto w-[50%] rounded-md shadow-[0_24px_48px_-16px_rgb(0_0_0/0.6)]"
          />
          <DevicePicture kind="phone" screen={SCREENS.guestMenu} className="absolute bottom-[3%] right-[8%] w-[32%]" />
        </>
      );
    case 2:
      return (
        <>
          <DevicePicture kind="phone" screen={SCREENS.guestDish} className="absolute left-[12%] top-[4%] w-[34%]" />
          <DevicePicture kind="phone" screen={SCREENS.guestList} className="absolute bottom-[4%] right-[12%] w-[34%]" />
        </>
      );
    case 3:
      return (
        <>
          <DevicePicture kind="tablet" screen={SCREENS.kitchenNew} className="absolute right-0 top-[8%] w-[88%]" />
          <DevicePicture kind="phone" screen={SCREENS.guestSent} className="absolute bottom-[4%] left-0 w-[24%]" />
        </>
      );
    case 4:
      return (
        <>
          <DevicePicture kind="tablet" screen={SCREENS.kitchenReady} className="absolute left-0 top-[8%] w-[86%]" />
          <DevicePicture kind="phone" screen={SCREENS.guestStatus} className="absolute bottom-[2%] right-0 w-[28%]" />
        </>
      );
    default:
      return (
        <>
          <DevicePicture kind="tablet" screen={SCREENS.transactions} className="absolute right-0 top-[8%] w-[84%]" />
          <DevicePicture kind="phone" screen={SCREENS.payment} className="absolute bottom-[2%] left-[2%] w-[31%]" />
        </>
      );
  }
}

/**
 * The opening and "Follow one order". A phone, a tablet and a QR card stay in view while the words scroll past, and move from
 * one step to the next. The scene (three.js) is fetched after the page has loaded; until then, and on a device that cannot or
 * should not run it, each step shows the same thing as a still picture.
 */
export function OrderStory() {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [live, setLive] = useState(false);

  useEffect(() => {
    if (!canRun3d()) return;
    let stop: (() => void) | undefined;
    let gone = false;

    const start = async () => {
      try {
        const { startStory } = await import("./story-scene");
        if (gone || !root.current || !canvas.current) return;
        const all = (name: string) => [...root.current!.querySelectorAll<HTMLElement>(`[data-story="${name}"]`)];
        const sections = all("stop");
        stop = startStory({
          canvas: canvas.current,
          sections,
          slots: all("slot"),
          words: sections.map((s) => s.querySelector<HTMLElement>('[data-story="words"]')),
          onReady: () => setLive(true),
          onFail: () => setLive(false),
        });
      } catch {
        // No WebGL, or the file did not arrive: the still pictures are already there.
      }
    };

    // After the page itself: the first screen never waits for three.js.
    let idle = 0;
    let timer = 0;
    const whenQuiet = () => {
      if ("requestIdleCallback" in window) idle = window.requestIdleCallback(() => void start(), { timeout: 2500 });
      else timer = globalThis.setTimeout(() => void start(), 400) as unknown as number;
    };
    if (document.readyState === "complete") whenQuiet();
    else window.addEventListener("load", whenQuiet, { once: true });

    // Someone who turns reduced motion on while reading gets the still pictures at once.
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onCalm = () => {
      if (!calm.matches) return;
      stop?.();
      setLive(false);
    };
    calm.addEventListener("change", onCalm);

    return () => {
      gone = true;
      window.removeEventListener("load", whenQuiet);
      calm.removeEventListener("change", onCalm);
      if (idle) window.cancelIdleCallback(idle);
      window.clearTimeout(timer);
      stop?.();
    };
  }, []);

  const still = cn("transition-opacity duration-500", live && "opacity-0");

  return (
    <div ref={root} className="relative isolate">
      <div aria-hidden className="absolute inset-0 -z-20 bg-copper-950" />
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
        <canvas
          ref={canvas}
          className={cn("sticky top-0 block h-[100svh] w-full transition-opacity duration-500", !live && "opacity-0")}
        />
      </div>

      <section data-story="stop" className="relative flex min-h-[100svh] items-center">
        <div aria-hidden className="absolute inset-0 -z-20 bg-white" />
        <div className="mx-auto grid w-full max-w-[1320px] gap-6 px-5 pb-6 pt-24 sm:px-8 lg:grid-cols-12 lg:items-center lg:gap-10 lg:pb-10 lg:pt-28">
          <div className="lg:col-span-5">
            <h1 className="text-balance text-[clamp(2.25rem,1.35rem+3.4vw,4rem)] font-bold leading-[1.06] tracking-[-0.035em] text-serve-strong">
              QR menus and table ordering for restaurants in Bhutan
            </h1>
            <p className="mt-4 max-w-[34rem] text-pretty text-base leading-relaxed text-serve sm:text-lg lg:mt-6">
              Guests scan the card on their table, read your menu and order from their own phone. Your staff accept it, the
              kitchen cooks it, and the bill adds itself up.
            </p>
            <div className="mt-6 flex flex-wrap gap-3 lg:mt-8">
              <Button asChild className="h-12 px-6 text-base md:h-12">
                <Link href="/signup">Register your restaurant</Link>
              </Button>
              <Button asChild variant="outline" className="h-12 px-6 text-base md:h-12">
                <a href="#pricing">See the prices</a>
              </Button>
            </div>
          </div>
          <div className="lg:col-span-7">
            <div data-story="slot" className={cn("relative mx-auto aspect-[1.25] w-full max-w-[34rem] lg:max-w-none", still)}>
              <Still stop={0} />
            </div>
          </div>
        </div>
      </section>

      <div id="how-it-works" className="text-white">
        <ol>
          {STEPS.map((step, i) => (
            <li key={step.title} data-story="stop" className="relative flex min-h-[100svh] items-center">
              <div className="mx-auto grid w-full max-w-[1320px] gap-6 px-5 pb-8 pt-20 sm:px-8 lg:grid-cols-12 lg:items-center lg:gap-10">
                <div data-story="words" className="order-2 lg:order-1 lg:col-span-5">
                  {i === 0 && (
                    <h2 className="mb-6 max-w-[22rem] text-balance text-2xl font-semibold leading-tight tracking-[-0.02em] text-copper-200 lg:mb-10 lg:text-3xl">
                      Follow one order, from the table to the bill
                    </h2>
                  )}
                  <h3 className="text-balance text-[clamp(1.75rem,1.2rem+2.2vw,3.25rem)] font-bold leading-[1.08] tracking-[-0.03em]">
                    {i + 1}. {step.title}
                  </h3>
                  <p className="mt-4 max-w-[32rem] text-pretty text-base leading-relaxed text-copper-100 sm:text-lg">{step.text}</p>
                  {i > 0 && <p className="mt-4 text-sm font-medium text-copper-200">Included in Premium</p>}
                </div>
                <div className="order-1 lg:order-2 lg:col-span-7">
                  <div
                    data-story="slot"
                    className={cn("relative mx-auto aspect-[1.25] w-full max-w-[34rem] lg:max-w-none", i === 1 && "max-lg:aspect-[1.05]", still)}
                  >
                    <Still stop={i + 1} />
                  </div>
                </div>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
