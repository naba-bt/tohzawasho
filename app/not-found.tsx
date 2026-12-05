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
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-screen px-6 py-12 text-center">
      <Image src="/tzs-logo.png" alt="Toh Zawa Sho" width={190} height={215} className="mb-4 h-auto w-16" priority />
      <p className="text-sm font-bold tracking-widest text-copper-800">404</p>
      <h1 className="text-2xl font-bold leading-tight text-text">This page doesn&apos;t exist</h1>
      <p className="max-w-sm text-base leading-relaxed text-stone-600">
        The link may be old or mistyped. Check the address, or start again from the home page.
      </p>
      <div className="mt-3">
        <HomeLink />
      </div>
    </main>
  );
}
