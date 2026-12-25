import Image from "next/image";
import Link from "next/link";
import { ReactNode } from "react";

import { DevicePicture } from "@/components/landing/device-frames";
import { SCREENS } from "@/components/landing/screens";

interface AuthLayoutProps {
  children: ReactNode;
  /** Words over the product picture, on a laptop only. Without them the picture stands alone. */
  aside?: ReactNode;
}

/**
 * Every page around signing in: the form on white, first and alone on a phone; on a laptop the real product beside it. The
 * pictures are lazy and hidden below that width, so a phone never downloads them.
 */
export default function AuthLayout({ children, aside }: AuthLayoutProps) {
  return (
    <div className="min-h-dvh w-full bg-white font-sans lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div className="flex min-h-dvh flex-col px-5 sm:px-8">
        <header className="flex h-16 shrink-0 items-center justify-between">
          <Link
            href="/"
            className="flex items-center gap-3 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4"
          >
            <Image src="/tzs-logo.png" alt="" width={190} height={215} className="h-11 w-auto" />
            <span className="font-heading text-lg font-bold tracking-[-0.02em] text-serve-strong">
              Toh Zawa Sho<span className="sr-only"> home page</span>
            </span>
          </Link>
          <a
            href="tel:+97517991226"
            className="inline-flex min-h-11 items-center rounded-sm text-sm font-medium text-serve hover:text-copper-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Help: 17991226
          </a>
        </header>
        <main className="mx-auto flex w-full max-w-[27rem] flex-1 flex-col py-8 sm:py-12 lg:justify-center">{children}</main>
      </div>

      <aside className="hidden overflow-hidden bg-copper-950 text-white lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col lg:justify-center lg:gap-[6vh] lg:pl-[8%]">
        {aside && <div className="pr-[8%]">{aside}</div>}
        <div className="relative w-[118%]">
          <DevicePicture kind="tablet" screen={SCREENS.ordersRequest} className="ml-[7%] w-[93%]" />
          <DevicePicture kind="phone" screen={SCREENS.guestMenu} className="absolute -bottom-[7%] left-0 w-[25%]" />
        </div>
      </aside>
    </div>
  );
}
