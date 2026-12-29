"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Menu } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import { useAuth } from "@/components/AuthProvider";
import css from "@/components/landing/landing.module.css";
import { Button } from "@/components/ui/shadcn-button";
import { cn } from "@/lib/utils";

const LINKS = [
  { href: "/#pricing", label: "Pricing" },
  { href: "/restaurants", label: "For restaurants" },
  { href: "/about", label: "About" },
  { href: "/contact", label: "Contact" },
];

const QUIET = "h-10 rounded-full px-4 text-[0.9375rem] font-medium text-serve-strong hover:bg-copper-900/[0.07] hover:text-serve-strong group-data-[dark]/bar:text-white group-data-[dark]/bar:hover:bg-white/10 group-data-[dark]/bar:hover:text-white md:h-10";
const FILLED =
  "h-10 rounded-full px-5 text-[0.9375rem] shadow-none md:h-10";
/** A button at the end of the full-screen menu. */
const ACTION = "h-12 rounded-full px-7 text-base md:h-12";

const DASHBOARD = "/owner-dashboard/menu-setup";

/** Whether the bar is over a dark part of the page: the last ground that spans the window at the height of the bar. */
function overNight() {
  const line = 36;
  const width = document.body.clientWidth;
  let night = false;
  for (const ground of document.querySelectorAll<HTMLElement>("[data-ground]")) {
    const r = ground.getBoundingClientRect();
    if (r.top <= line && r.bottom > line && r.left <= 0 && r.right >= width && !ground.closest("[data-forming]"))
      night = ground.dataset.ground === "night";
  }
  return night;
}

/**
 * At the top of a page the bar has no ground and is part of the opening. Scrolling down slides it away; scrolling up brings
 * it back on a see-through haze in the colour of the page, light or dark like the part below it. The haze fades out under the
 * bar: a line or an edge there would cut the bar off from the page.
 */
function useBar() {
  const [bar, setBar] = useState({ hidden: false, glass: false, dark: false });

  useEffect(() => {
    let last = window.scrollY;
    const read = () => {
      // Phones let a page be pulled past its ends; that is not a change of direction.
      const end = document.documentElement.scrollHeight - window.innerHeight;
      const y = Math.min(Math.max(window.scrollY, 0), Math.max(end, 0));
      const moved = y - last;
      const still = y > 8 && Math.abs(moved) < 6;
      if (!still) last = y;
      const dark = overNight();
      setBar((was) => {
        // On the way down the ground stays as it was, so the bar of the opening leaves without a flash of white.
        const move = still ? was : y <= 8 ? { hidden: false, glass: false } : moved > 0 ? { hidden: true, glass: was.glass } : { hidden: false, glass: true };
        return move.hidden === was.hidden && move.glass === was.glass && dark === was.dark ? was : { ...move, dark };
      });
    };
    window.addEventListener("scroll", read, { passive: true });
    return () => window.removeEventListener("scroll", read);
  }, []);

  return bar;
}

export default function LandingHeader() {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const bar = useBar();
  const hidden = bar.hidden && !open;
  const { user, loading } = useAuth();
  const path = usePathname();
  const current = (href: string) => (path === href ? ("page" as const) : undefined);
  // Until we know whether someone is signed in, the two buttons keep their place but cannot be pressed.
  const checking = loading && !user;

  // An iPad that is turned gets the links in the bar itself, so the menu has nothing left to do.
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 1024px)");
    const change = () => wide.matches && setOpen(false);
    wide.addEventListener("change", change);
    return () => wide.removeEventListener("change", change);
  }, []);

  return (
    <header
      data-dark={bar.dark || undefined}
      className={cn(
        "group/bar fixed inset-x-0 top-0 z-50 transition-[transform,opacity] duration-500 [transition-timing-function:cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-opacity motion-reduce:duration-200",
        // Someone on the keyboard always sees the link they are on.
        hidden &&
          "-translate-y-full [transition-timing-function:cubic-bezier(0.77,0,0.175,1)] has-[:focus-visible]:translate-y-0 motion-reduce:translate-y-0 motion-reduce:opacity-0 motion-reduce:has-[:focus-visible]:opacity-100 motion-reduce:[&:not(:has(:focus-visible))]:pointer-events-none"
      )}
    >
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-x-0 -bottom-8 top-0 -z-10 bg-[#f8f5f2]/80 backdrop-blur-xl transition-[opacity,background-color] duration-300 group-data-[dark]/bar:bg-[#2b1a0f]/75 supports-[not(backdrop-filter:blur(1px))]:bg-[#f8f5f2]/95 supports-[not(backdrop-filter:blur(1px))]:group-data-[dark]/bar:bg-[#2b1a0f]/95",
          css.haze,
          bar.glass ? "opacity-100" : "opacity-0",
          hidden && "group-has-[:focus-visible]/bar:opacity-100"
        )}
      />
      <div className="mx-auto flex h-16 max-w-[82.5rem] items-center justify-between gap-6 px-5 sm:px-8 lg:grid lg:h-[4.5rem] lg:grid-cols-[1fr_auto_1fr]">
        <Link
          href="/"
          className="relative flex shrink-0 items-center justify-self-start rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4"
        >
          <Image src="/tzs-logo.png" alt="Toh Zawa Sho, home page" width={190} height={215} className="h-11 w-auto transition-opacity duration-300 group-data-[dark]/bar:opacity-0" />
          <Image src="/brand/tzs-logo-dark.png" alt="" width={190} height={215} className="absolute inset-0 h-11 w-auto opacity-0 transition-opacity duration-300 group-data-[dark]/bar:opacity-100" />
        </Link>

        <nav aria-label="Main" className="hidden h-full items-center gap-9 lg:flex">
          {LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              aria-current={current(l.href)}
              className="relative flex h-full items-center text-[0.9375rem] font-medium text-serve transition-colors duration-300 group-data-[dark]/bar:text-copper-100 group-data-[dark]/bar:after:bg-copper-200 group-data-[dark]/bar:hover:text-white group-data-[dark]/bar:aria-[current=page]:text-white after:absolute after:inset-x-0 after:bottom-4 after:h-0.5 after:rounded-full after:origin-left after:scale-x-0 after:bg-copper-700 after:transition-transform after:duration-200 after:[transition-timing-function:cubic-bezier(0.23,1,0.32,1)] hover:text-copper-900 focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 aria-[current=page]:text-copper-900 aria-[current=page]:after:scale-x-100 motion-reduce:after:transition-none"
            >
              <span className={css.roll} data-text={l.label}>
                <span>{l.label}</span>
              </span>
            </Link>
          ))}
        </nav>

        <div className="flex items-center gap-1 justify-self-end">
          <div className={cn("hidden items-center gap-1 sm:flex", checking && "invisible")}>
            {user ? (
              <Button asChild className={FILLED}>
                <Link href={DASHBOARD}>Dashboard</Link>
              </Button>
            ) : (
              <>
                <Button asChild variant="ghost" className={QUIET}>
                  <Link href="/login">Sign in</Link>
                </Button>
                <Button asChild className={FILLED}>
                  <Link href="/signup">Register</Link>
                </Button>
              </>
            )}
          </div>

          <Dialog.Root open={open} onOpenChange={setOpen}>
            <Dialog.Trigger asChild>
              <Button variant="ghost" size="icon" className="-mr-3 size-12 rounded-full group-data-[dark]/bar:text-white group-data-[dark]/bar:hover:bg-white/10 md:size-12 lg:hidden" aria-label="Open menu">
                <Menu aria-hidden className="!size-6" />
              </Button>
            </Dialog.Trigger>
            <Dialog.Portal>
              {/* The overlay is the ground of the menu and scrolls when the window is very low. The content must be inside it. */}
              <Dialog.Overlay className={cn("fixed inset-0 z-50 overflow-y-auto overscroll-contain", css.day, css.menu)}>
                <Dialog.Content
                  aria-describedby={undefined}
                  // The menu itself takes the focus, so no ring stands around the cross when it opens. Tab goes to the cross first.
                  onOpenAutoFocus={(e) => {
                    e.preventDefault();
                    (e.currentTarget as HTMLElement).focus();
                  }}
                  className={cn("flex min-h-full flex-col focus:outline-none", css.menuPage)}
                >
                  <Dialog.Title className="sr-only">Menu</Dialog.Title>
                  {/* The same row as the bar below it, so the logo stays where it is and the cross takes the place of the lines. */}
                  <div className="flex h-16 shrink-0 items-center justify-between px-5 sm:px-8">
                    <Link
                      href="/"
                      onClick={close}
                      className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4"
                    >
                      <Image src="/tzs-logo.png" alt="Toh Zawa Sho, home page" width={190} height={215} className="h-11 w-auto" />
                    </Link>
                    <Dialog.Close asChild>
                      <Button variant="ghost" size="icon" className="-mr-3 size-12 rounded-full bg-copper-900/[0.07] text-serve-strong hover:bg-copper-900/[0.12] hover:text-serve-strong md:size-12" aria-label="Close menu">
                        <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" className={cn("!size-6", css.cross)}>
                          <path d="M4 12h16" />
                          <path d="M4 12h16" />
                        </svg>
                      </Button>
                    </Dialog.Close>
                  </div>

                  <div className="flex grow flex-col justify-between gap-8 px-5 pb-8 pt-2 sm:px-8 sm:pb-10 sm:pt-8 sm:short:gap-4 sm:short:pb-5 sm:short:pt-1">
                    <nav aria-label="Main" className="flex grow flex-col sm:short:grid sm:short:grid-cols-2 sm:short:gap-x-10">
                      {[{ href: "/", label: "Home" }, ...LINKS].map((l, i) => (
                        <Link
                          key={l.href}
                          href={l.href}
                          aria-current={current(l.href)}
                          onClick={close}
                          style={{ animationDelay: `${90 + i * 40}ms` }}
                          className={cn(
                            "flex max-h-28 min-h-14 flex-1 items-center border-b border-copper-900/10 font-heading text-[clamp(1.625rem,1.05rem+3.4vw,3rem)] font-medium leading-tight tracking-[-0.025em] [word-spacing:0.06em] text-serve-strong transition-colors hover:text-copper-800 focus-visible:rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=page]:text-copper-800 sm:short:min-h-12 sm:short:text-2xl",
                            css.menuItem
                          )}
                        >
                          {l.label}
                        </Link>
                      ))}
                    </nav>
                    <div
                      onClick={close}
                      style={{ animationDelay: "320ms" }}
                      className={cn("grid gap-3 sm:flex", css.menuItem, checking && "invisible")}
                    >
                      {user ? (
                        <Button asChild className={ACTION}>
                          <Link href={DASHBOARD}>Dashboard</Link>
                        </Button>
                      ) : (
                        <>
                          <Button asChild className={ACTION}>
                            <Link href="/signup">Register your restaurant</Link>
                          </Button>
                          <Button asChild variant="outline" className={cn(ACTION, "bg-white")}>
                            <Link href="/login">Sign in</Link>
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                </Dialog.Content>
              </Dialog.Overlay>
            </Dialog.Portal>
          </Dialog.Root>
        </div>
      </div>
    </header>
  );
}
