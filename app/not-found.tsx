// app/not-found.tsx
// The 404 for every address that matches no page, and for any notFound() that has no closer not-found file (the
// guest menus, the dashboards and the receipt have their own). Signed out or signed in, an unknown address ends here:
// the proxy no longer sends unknown addresses to /login. Static: it reads nothing; only the link reads the session.
import type { Metadata } from "next";
import Image from "next/image";
import HomeLink from "@/components/errors/HomeLink";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <main data-site className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-[#f8f5f2] px-6 py-10 text-center short:flex-row short:gap-10 short:text-left">
      {/* The picture has a white ground, which takes the colour of the page. */}
      <Image
        src="/landing/empty-plate.webp"
        alt=""
        width={1000}
        height={760}
        className="order-2 h-auto w-[min(27rem,82vw,50svh)] mix-blend-multiply short:w-[min(42vw,80svh)]"
        sizes="27rem"
        priority
      />
      <Image src="/tzs-logo.png" alt="Toh Zawa Sho" width={190} height={215} className="order-1 h-12 w-auto short:absolute short:left-8 short:top-4" priority />
      <div className="order-3">
        <h1 className="text-balance text-[clamp(2rem,1.5rem+2vw,3rem)] font-medium leading-[1.08] tracking-[-0.03em] text-serve-strong">
          This page doesn&apos;t exist
        </h1>
        <p className="mx-auto mb-7 mt-3 max-w-[26rem] text-balance text-base leading-relaxed text-serve short:mx-0 short:mb-5">
          The link may be old or mistyped (error 404). Check the address, or start again from the home page.
        </p>
        <HomeLink />
      </div>
    </main>
  );
}
