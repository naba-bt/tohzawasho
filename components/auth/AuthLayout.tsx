import Image from "next/image";
import { ReactNode } from "react";

import LandingHeader from "@/components/header/landing-header";
import { Ground } from "@/components/landing/grounds";
import { cn } from "@/lib/utils";
import TableCard from "./TableCard";
import css from "./auth.module.css";

interface AuthLayoutProps {
  children: ReactNode;
  /** At sign-up: the restaurant's name so far. It appears on the table card beside the form. */
  cardName?: string;
  /** The other way to go, under the form: to sign in, or to register. */
  foot?: ReactNode;
  /** The way out, at the right end of the top bar. With it the bar has no menu and the form no foot: the first set-up, where every other page would send you back. */
  exit?: ReactNode;
}

const HELP = (
  <a
    href="tel:+97517991226"
    className="inline-flex min-h-11 items-center rounded-sm hover:text-copper-800 hover:underline hover:underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
  >
    Help: 17991226
  </a>
);

/**
 * Every page around signing in has the top bar of the site and one short form on the ground of the home page. The table card and
 * the guest's phone stand beside the form, or below it where the window is higher than it is wide. Its pictures are lazy, so a
 * small phone without room for them never downloads them.
 */
export default function AuthLayout({ children, cardName, foot, exit }: AuthLayoutProps) {
  return (
    <div
      data-site
      className="relative isolate flex min-h-dvh w-full flex-col overflow-x-clip font-sans selection:bg-copper-200 selection:text-copper-950"
    >
      <Ground tone="day" />
      {exit ? (
        <header className="absolute inset-x-0 top-0">
          <div className="mx-auto flex h-16 max-w-[82.5rem] items-center gap-5 px-5 text-[0.9375rem] text-serve sm:px-8 lg:h-[4.5rem]">
            <Image src="/tzs-logo.png" alt="Toh Zawa Sho" width={190} height={215} className="mr-auto h-11 w-auto" />
            {HELP}
            {exit}
          </div>
        </header>
      ) : (
        <LandingHeader />
      )}
      <div className={css.frame}>
        <main
          className={cn(
            css.form,
            "rounded-[1.75rem] bg-white shadow-[0_2px_4px_rgb(70_41_15/0.05),0_32px_64px_-32px_rgb(70_41_15/0.4)]"
          )}
        >
          {children}
          {!exit && (
            <div className="mt-5 flex flex-wrap items-center justify-between gap-x-4 border-t border-serve-strong/10 pt-3 text-[0.9375rem] text-serve">
              {/* The link in this line answers a finger 44 px high, not only on its letters. */}
              {foot && <p className="py-2 [&>a]:relative [&>a]:after:absolute [&>a]:after:-inset-x-2 [&>a]:after:-inset-y-3">{foot}</p>}
              {HELP}
            </div>
          )}
        </main>
        <div className={css.picture}>
          <TableCard name={cardName} />
        </div>
      </div>
    </div>
  );
}
