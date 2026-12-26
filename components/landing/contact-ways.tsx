"use client";

import { ArrowUpRight, Check, Copy, type LucideIcon, Mail, MapPin, Phone } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { cn } from "@/lib/utils";

const MAP =
  "https://www.google.com/maps/place/Innovate+Bhutan/@27.4705606,89.6287317,17z/data=!3m1!4b1!4m6!3m5!1s0x39e1958c05b92fab:0xc7f58bfe4ccb463f!8m2!3d27.4705559!4d89.6313066!16s%2Fg%2F11np202j3v?entry=ttu&g_ep=EgoyMDI1MTAxNC4wIKXMDSoASAFQAw%3D%3D";

const eachMinute = (tick: () => void) => {
  const id = window.setInterval(tick, 15_000);
  return () => window.clearInterval(id);
};
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const minuteNow = () => Math.floor(Date.now() / 60_000);

/** When we answer the phone, and once the page runs in a browser what time it is here. Bhutan keeps UTC+6 all year. */
export function OfficeHours({ className }: { className?: string }) {
  const minute = useSyncExternalStore(eachMinute, minuteNow, () => null);
  const here = minute === null ? null : new Date(minute * 60_000 + 6 * 3_600_000);
  const hour = here?.getUTCHours() ?? 0;
  const answering = !!here && here.getUTCDay() >= 1 && here.getUTCDay() <= 5 && hour >= 9 && hour < 18;

  return (
    <p className={cn("text-balance text-[0.9375rem] leading-relaxed text-serve", className)}>
      We answer Monday to Friday, 9 AM to 6 PM.
      {here && (
        <span className="mt-1 flex items-center gap-2 font-medium text-serve-strong stacked:justify-center">
          <span aria-hidden className={cn("size-2 rounded-full", answering ? "bg-green-700" : "bg-serve-strong/35")} />
          <span className="tabular-nums">
            In Thimphu it is now {DAYS[here.getUTCDay()]}, {hour % 12 || 12}:{String(here.getUTCMinutes()).padStart(2, "0")}{" "}
            {hour < 12 ? "AM" : "PM"}
          </span>
        </span>
      )}
    </p>
  );
}

const SMALL =
  "inline-flex size-11 shrink-0 items-center justify-center gap-2 rounded-full bg-white text-[0.9375rem] font-medium text-serve-strong shadow-[0_0_0_1px_rgb(31_26_23/0.07)] transition-colors duration-200 md:w-[6.5rem]";

/** For a computer that cannot call, or has no mail program: take the number or the address with you. */
function CopyButton({ value, name }: { value: string; name: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
        } catch {
          return;
        }
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 2000);
      }}
      className={cn(SMALL, "relative z-10 hover:bg-copper-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2")}
    >
      {copied ? <Check aria-hidden className="size-4 text-green-800" strokeWidth={2.25} /> : <Copy aria-hidden className="size-4" strokeWidth={1.75} />}
      <span aria-live="polite" className="max-md:sr-only">
        {copied ? "Copied" : "Copy"}
      </span>
      <span className="sr-only">{name}</span>
    </button>
  );
}

const WAYS: { id: string; icon: LucideIcon; title: string; note: string; value: string; href: string; copy?: string }[] = [
  {
    id: "call",
    icon: Phone,
    title: "Call us",
    note: "The quickest way to an answer.",
    value: "+975 17991226",
    href: "tel:+97517991226",
    copy: "the phone number",
  },
  {
    id: "write",
    icon: Mail,
    title: "Write to us",
    note: "Add your restaurant's name and number, so we can call you back.",
    value: "info@naba-tech.com",
    href: "mailto:info@naba-tech.com",
    copy: "the email address",
  },
  {
    id: "visit",
    icon: MapPin,
    title: "Visit us",
    note: "Call first, so someone is there to meet you.",
    value: "Innovate Bhutan, Nazhoen Pelri, YDF Complex, Genyén Lam SW, Thimphu",
    href: MAP,
  },
];

/** Three ways to reach us, each a wide row that can be pressed anywhere. */
export function ContactWays() {
  return (
    <ul className="border-t border-serve-strong/10">
      {WAYS.map(({ id, icon: Icon, title, note, value, href, copy }) => (
        <li
          key={id}
          id={id}
          className="group relative grid scroll-mt-28 gap-x-10 gap-y-5 border-b border-serve-strong/10 py-8 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:items-center lg:py-10"
        >
          <div className="flex items-start gap-4">
            <span className="grid size-12 shrink-0 place-items-center rounded-full bg-copper-100 text-copper-800 transition-colors duration-200 group-hover:bg-copper-700 group-hover:text-white">
              <Icon aria-hidden className="size-5" strokeWidth={1.75} />
            </span>
            <div>
              <h3 className="pt-0.5 text-xl font-medium tracking-[-0.015em] text-serve-strong lg:text-2xl">{title}</h3>
              <p className="mt-1 max-w-[34ch] text-balance leading-relaxed text-serve">{note}</p>
            </div>
          </div>
          <div className="flex items-center justify-between gap-4 min-[360px]:max-md:pl-16 md:gap-6">
            <a
              href={href}
              {...(copy ? {} : { target: "_blank", rel: "noopener noreferrer" })}
              className={cn(
                "min-w-0 text-balance rounded-sm font-heading font-medium text-serve-strong [word-spacing:0.08em] after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-ring",
                copy
                  ? "break-words text-[clamp(1.25rem,1rem+1.6vw,2.25rem)] leading-tight tracking-[-0.03em] tabular-nums"
                  : "max-w-[26ch] text-lg leading-snug sm:text-xl tracking-[-0.02em] lg:text-2xl"
              )}
            >
              {value}
              {!copy && <span className="sr-only"> (opens Google Maps)</span>}
            </a>
            {copy ? (
              <CopyButton value={value} name={copy} />
            ) : (
              <span aria-hidden className={cn(SMALL, "group-hover:bg-copper-100")}>
                <ArrowUpRight className="size-4" strokeWidth={1.75} />
                <span className="max-md:hidden">Map</span>
              </span>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
