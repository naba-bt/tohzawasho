"use client";

import Image from "next/image";
import { useEffect, useRef, type FocusEvent } from "react";

import { cn } from "@/lib/utils";
import { DeviceFrame, DevicePicture, PagePicture } from "./device-frames";
import { Ground } from "./grounds";
import css from "./landing.module.css";
import { Recording, RecordingVideo } from "./recording";
import { CLIPS, SCREENS } from "./screens";
import { pinned, useScrollScene } from "./use-scroll-scene";

/** From right to left only in a window that is wide enough and not upright. The same condition is in landing.module.css (.side). */
const SIDEWAYS = "(min-width: 1024px) and (min-height: 640px) and (min-aspect-ratio: 9/10) and (prefers-reduced-motion: no-preference)";

const PANEL = "relative isolate flex flex-col overflow-hidden rounded-[2rem] p-7 sm:rounded-[2.5rem] sm:p-10 lg:p-12";
const TITLE = "text-balance text-[clamp(1.75rem,1.2rem+1.7vw,2.75rem)] font-medium leading-[1.06] tracking-[-0.032em]";
const TEXT = "mt-4 text-balance text-base leading-relaxed xl:text-lg";
const NOTE = "text-balance mt-4 text-sm font-medium";

/** The parts of a service after the order is sent: big panels that pass from right to left while the page scrolls down. */
export function ServicePanels() {
  const section = useRef<HTMLElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLSpanElement>(null);
  /** Measured once per size, so a scroll never has to ask the browser for the layout. */
  const size = useRef({ travel: 0, window: 1, pictures: [] as { el: HTMLElement; left: number }[] });

  useEffect(() => {
    const t = track.current;
    const f = frame.current;
    if (!t || !f) return;
    const measure = () => {
      size.current = {
        travel: Math.max(t.scrollWidth - f.clientWidth, 0),
        window: f.clientWidth,
        pictures: [...t.querySelectorAll<HTMLElement>("[data-drift]")].map((el) => ({
          el,
          left: el.closest<HTMLElement>("[data-panel]")!.offsetLeft,
        })),
      };
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(t);
    watch.observe(f);
    return () => watch.disconnect();
  }, []);

  useScrollScene(
    section,
    pinned,
    (p) => {
      if (!track.current || !bar.current) return;
      const { travel, window: width, pictures } = size.current;
      if (p === null) {
        track.current.style.transform = "";
        pictures.forEach(({ el }) => (el.style.transform = ""));
        return;
      }
      const x = p * travel;
      track.current.style.transform = `translate3d(${-x}px, 0, 0)`;
      bar.current.style.transform = `scaleX(${p})`;
      // The picture in a panel arrives a little after its panel, so the panels feel deep.
      pictures.forEach(({ el, left }) => {
        const away = Math.min(Math.max((left - x) / width, 0), 1);
        el.style.transform = `translate3d(${away * 14}%, 0, 0)`;
      });
    },
    SIDEWAYS
  );

  /** With the Tab key: scroll the page to where the panel with the focused button is on screen. */
  const show = (e: FocusEvent) => {
    const s = section.current;
    const panel = (e.target as HTMLElement).closest<HTMLElement>("[data-panel]");
    if (!s || !panel || !window.matchMedia(SIDEWAYS).matches) return;
    const seen = e.target.getBoundingClientRect();
    if (seen.left >= 0 && seen.right <= window.innerWidth) return;
    const { travel, window: width } = size.current;
    const x = Math.min(Math.max(panel.offsetLeft - (width - panel.offsetWidth) / 2, 0), travel);
    const top = s.getBoundingClientRect().top + window.scrollY;
    window.scrollTo({ top: top + (x / Math.max(travel, 1)) * (s.offsetHeight - window.innerHeight) });
  };

  return (
    <section ref={section} className={cn(css.side, "relative isolate")}>
      <Ground tone="mist" />
      <div ref={frame} className={css.sideStage}>
        <div ref={track} onFocus={show} className={css.sideTrack}>
          <div className="flex flex-col justify-center lg:w-[26rem] lg:shrink-0 lg:pr-6 xl:w-[30rem]">
            <h2 className="max-w-[11ch] text-[clamp(2.5rem,1.4rem+3.6vw,4.75rem)] font-medium leading-[1] tracking-[-0.04em] text-serve-strong">
              One app for the whole service
            </h2>
          </div>

          <article data-panel className={cn(PANEL, css.panel, "bg-[#f0dfcf] text-serve-strong")}>
            <div className="grid flex-1 items-center gap-8 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)]">
              <div>
                <h3 className={TITLE}>Guests call a waiter with one tap</h3>
                <p className={cn(TEXT, "text-serve")}>
                  The table number shows up on your staff screen with a bell. Someone goes over, taps Done, and the call is closed.
                </p>
                <p className={cn(NOTE, "text-copper-900")}>
                  In both plans. This recording shows the Premium Orders page; on Basic, calls ring on the Tables page.
                </p>
              </div>
              <div data-drift>
                <Recording label="the waiter call" buttonClassName="text-copper-900">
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
            </div>
          </article>

          <article data-panel className={cn(PANEL, css.panel, "bg-[#2b1a0f] text-white")}>
            <Ground tone="night" />
            <div className="grid flex-1 items-center gap-8 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-12">
              <div data-drift className="order-2 lg:order-1">
                <Recording label="the kitchen recording" buttonClassName="text-copper-100 hover:bg-white/10 focus-visible:ring-white focus-visible:ring-offset-[#2b1a0f]">
                  <DeviceFrame kind="tablet">
                    <RecordingVideo clip={CLIPS.kitchen} />
                  </DeviceFrame>
                </Recording>
              </div>
              <div className="order-1 lg:order-2">
                <h3 className={TITLE}>The kitchen works from one screen</h3>
                <p className={cn(TEXT, "text-copper-100")}>
                  New dishes ring a bell and show how long they have waited. If your bar works apart, it gets its own screen with
                  only the drinks on it.
                </p>
                <p className={cn(NOTE, "text-copper-200")}>Included in Premium</p>
                <DevicePicture kind="tablet" screen={SCREENS.bar} className="mt-8 hidden w-[78%] lg:block" />
              </div>
            </div>
          </article>

          <article data-panel className={cn(PANEL, css.panel, "bg-white text-serve-strong")}>
            <div className="grid gap-x-10 lg:grid-cols-2 lg:items-end">
              <h3 className={TITLE}>Change your menu once, and every table has it</h3>
              <p className={cn(TEXT, "text-serve lg:mt-0 lg:pb-9")}>
                Add a dish with its photo, sizes and price. Out of trout tonight? Tap Sold out and nobody can order it. There is
                nothing to print again.
              </p>
            </div>
            <div data-drift className="mt-8 lg:-mb-40">
              <Recording label="the guest's recording" buttonClassName="lg:absolute lg:-top-1 lg:right-0 lg:mt-0 lg:-translate-y-full" className="relative">
                <div className="relative lg:pr-[12%]">
                  <PagePicture screen={SCREENS.menuSetup} sizes="(min-width: 1024px) 60vw, 90vw" />
                  <DeviceFrame
                    kind="phone"
                    className="relative mx-auto -mt-16 w-[62%] max-w-[15rem] sm:absolute sm:-bottom-6 sm:right-4 sm:mt-0 sm:w-[24%] sm:max-w-none lg:-top-2 lg:bottom-auto lg:right-0 lg:w-[21%]"
                  >
                    <RecordingVideo clip={CLIPS.guest} />
                  </DeviceFrame>
                </div>
              </Recording>
            </div>
          </article>

          <article data-panel className={cn(PANEL, css.panel, "bg-[#f0dfcf] text-serve-strong")}>
            <div className="grid flex-1 gap-10 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)] lg:items-center">
              <Image
                src={SCREENS.qrCard.src}
                width={SCREENS.qrCard.width}
                height={SCREENS.qrCard.height}
                alt={SCREENS.qrCard.alt}
                sizes="(min-width: 1024px) 340px, 70vw"
                className="mx-auto h-auto w-[70%] max-w-[21.25rem] rounded-md shadow-[0_28px_56px_-20px_rgb(70_41_15/0.6)] lg:w-full"
              />
              <div className="order-first lg:order-none lg:self-start">
                <h3 className={cn(TITLE, "max-w-[16ch]")}>A printed card for each table</h3>
                <p className={cn(TEXT, "max-w-[54ch] text-serve")}>
                  Choose the colours and fonts, then print one A6 card for each table. If a card is lost or copied, give that table
                  a new code and the old one stops working.
                </p>
                <div data-drift className="mt-8 lg:-mb-[30rem] lg:-mr-24">
                  <PagePicture screen={SCREENS.tables} sizes="(min-width: 1024px) 50vw, 90vw" />
                </div>
              </div>
            </div>
          </article>
        </div>
        <span aria-hidden className={css.sideBar}>
          <span ref={bar} />
        </span>
      </div>
    </section>
  );
}
