"use client";

import { Menu } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";

import { useAuth } from "@/components/AuthProvider";
import { Button } from "@/components/ui/shadcn-button";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

const LINKS = [
  { href: "/#pricing", label: "Pricing" },
  { href: "/restaurants", label: "For restaurants" },
  { href: "/about", label: "About" },
  { href: "/contact", label: "Contact" },
];

const DASHBOARD = "/owner-dashboard/menu-setup";

export default function LandingHeader() {
  const [open, setOpen] = useState(false);
  const { user, loading } = useAuth();
  const path = usePathname();
  const current = (href: string) => (path === href ? ("page" as const) : undefined);
  // Until we know whether someone is signed in, the two buttons keep their place but cannot be pressed.
  const checking = loading && !user;

  return (
    <header className="fixed inset-x-0 top-0 z-50 border-b border-copper-100 bg-white">
      <div className="mx-auto flex h-16 max-w-[1320px] items-center justify-between gap-6 px-5 sm:px-8">
        <Link
          href="/"
          className="flex items-center gap-3 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4"
        >
          <Image src="/tzs-logo.png" alt="" width={190} height={215} className="h-11 w-auto" />
          <span className="font-heading text-lg font-bold tracking-[-0.02em] text-serve-strong">Toh Zawa Sho</span>
        </Link>

        <nav aria-label="Main" className="hidden items-center gap-1 lg:flex">
          {LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              aria-current={current(l.href)}
              className="rounded-md px-3 py-2 text-[0.9375rem] font-medium text-serve transition-colors hover:text-copper-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:text-copper-800 aria-[current=page]:underline aria-[current=page]:decoration-2 aria-[current=page]:underline-offset-8"
            >
              {l.label}
            </Link>
          ))}
        </nav>

        <div className="flex items-center gap-2">
          <div className={cn("hidden items-center gap-2 sm:flex", checking && "invisible")}>
            {user ? (
              <Button asChild className="px-5 md:h-10">
                <Link href={DASHBOARD}>Dashboard</Link>
              </Button>
            ) : (
              <>
                <Button asChild variant="ghost" className="px-4 md:h-10">
                  <Link href="/login">Sign in</Link>
                </Button>
                <Button asChild className="px-5 md:h-10">
                  <Link href="/signup">Register</Link>
                </Button>
              </>
            )}
          </div>

          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" className="md:h-11 md:w-11 lg:hidden" aria-label="Open menu">
                <Menu aria-hidden className="!size-6" />
              </Button>
            </SheetTrigger>
            <SheetContent side="right" className="flex w-[min(20rem,85vw)] flex-col bg-white">
              <SheetTitle className="font-heading text-lg">Menu</SheetTitle>
              <SheetDescription className="sr-only">Pages of this site</SheetDescription>
              <nav aria-label="Main" className="mt-4 flex flex-col">
                {[{ href: "/", label: "Home" }, ...LINKS].map((l) => (
                  <Link
                    key={l.href}
                    href={l.href}
                    aria-current={current(l.href)}
                    onClick={() => setOpen(false)}
                    className="flex min-h-12 items-center rounded-md text-lg font-medium text-serve-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:text-copper-800"
                  >
                    {l.label}
                  </Link>
                ))}
              </nav>
              <div className={cn("mt-6 grid gap-3", checking && "invisible")} onClick={() => setOpen(false)}>
                {user ? (
                  <Button asChild className="h-12 text-base">
                    <Link href={DASHBOARD}>Dashboard</Link>
                  </Button>
                ) : (
                  <>
                    <Button asChild className="h-12 text-base">
                      <Link href="/signup">Register your restaurant</Link>
                    </Button>
                    <Button asChild variant="outline" className="h-12 text-base">
                      <Link href="/login">Sign in</Link>
                    </Button>
                  </>
                )}
              </div>
            </SheetContent>
          </Sheet>
        </div>
      </div>
    </header>
  );
}
