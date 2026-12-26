import { Lock } from "lucide-react";
import Image from "next/image";

import { cn } from "@/lib/utils";
import type { Screen } from "./screens";

// The same proportions as the 3D devices (story-scene.ts), so the swap from picture to scene is hard to notice.
const FRAMES = {
  phone: {
    aspect: "498 / 1036",
    radius: "13.6% / 6.55%",
    glass: "0.62% 1.3%",
    glassRadius: "12.9% / 6.1%",
    inset: "1.75% 3.6%",
    screenRadius: "11.6% / 5.5%",
    metal: "linear-gradient(100deg,#d9d2ca 0%,#8f867d 14%,#b9b0a7 50%,#7d756d 86%,#cfc7bf 100%)",
  },
  tablet: {
    aspect: "1053 / 748",
    radius: "2.5% / 3.5%",
    glass: "0.6% 0.43%",
    glassRadius: "2.2% / 3.1%",
    inset: "3.55% 2.52%",
    screenRadius: "1.3% / 1.9%",
    metal: "linear-gradient(100deg,#eae6e2 0%,#b4ada6 12%,#d6d1cc 50%,#a59e97 88%,#e4dfda 100%)",
  },
} as const;

/**
 * A device around a real screen: metal, black glass, the camera, and a soft light on the glass. Sizes are in percent, so a
 * frame looks the same at any width: give it a width and it does the rest.
 */
export function DeviceFrame({
  kind,
  className,
  children,
}: {
  kind: keyof typeof FRAMES;
  className?: string;
  children: React.ReactNode;
}) {
  const f = FRAMES[kind];
  return (
    <div
      className={cn("relative shadow-[0_2px_4px_rgb(31_26_23/0.25),0_28px_56px_-18px_rgb(31_26_23/0.5)]", className)}
      style={{ aspectRatio: f.aspect, borderRadius: f.radius, background: f.metal }}
    >
      <div aria-hidden className="absolute bg-[#0d0b0a]" style={{ inset: f.glass, borderRadius: f.glassRadius }} />
      <div className="absolute flex flex-col overflow-hidden bg-white" style={{ inset: f.inset, borderRadius: f.screenRadius }}>
        {children}
      </div>
      {kind === "phone" && (
        <span aria-hidden className="absolute left-1/2 top-[3.35%] aspect-square w-[3.7%] -translate-x-1/2 rounded-full bg-[#0d0b0a]" />
      )}
      <span
        aria-hidden
        className="pointer-events-none absolute bg-[linear-gradient(118deg,rgb(255_255_255/0.14)_0%,rgb(255_255_255/0.05)_30%,transparent_30.4%)]"
        style={{ inset: f.glass, borderRadius: f.glassRadius }}
      />
    </div>
  );
}

const BARS = {
  phone: { top: ["/landing/phone-top.webp", 780, 192], bottom: ["/landing/phone-bottom.webp", 780, 44] },
  tablet: { top: ["/landing/tablet-top.webp", 1770, 117], bottom: null },
} as const;

/** The status bar and the browser's address bar, around a recording. The still pictures already have them inside. */
export function BrowserBars({ kind, children }: { kind: keyof typeof BARS; children: React.ReactNode }) {
  const { top, bottom } = BARS[kind];
  const bar = ([src, width, height]: readonly [string, number, number]) => (
    <Image src={src} width={width} height={height} alt="" unoptimized className="h-auto w-full shrink-0" />
  );
  return (
    <>
      {bar(top)}
      <div className="min-h-0 flex-1">{children}</div>
      {bottom && bar(bottom)}
    </>
  );
}

/** The pictures in the walk are served as they are (`unoptimized`), so the 3D scene re-uses the same downloaded file. */
export function DevicePicture({
  kind,
  screen,
  className,
  first = false,
}: {
  kind: "phone" | "tablet";
  screen: Screen;
  className?: string;
  /** On the first screen: load it at once. */
  first?: boolean;
}) {
  return (
    <DeviceFrame kind={kind} className={className}>
      <Image
        src={screen.src}
        width={screen.width}
        height={screen.height}
        alt={screen.alt}
        unoptimized
        loading={first ? "eager" : "lazy"}
        fetchPriority={first ? "high" : undefined}
        className="h-full w-full object-cover object-top"
      />
    </DeviceFrame>
  );
}

/** A page on a laptop, inside a browser window. */
export function PagePicture({ screen, sizes, className }: { screen: Screen; sizes: string; className?: string }) {
  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl bg-white shadow-[0_0_0_1px_rgb(70_41_15/0.12),0_2px_6px_rgb(70_41_15/0.08),0_32px_64px_-28px_rgb(70_41_15/0.45)] sm:rounded-2xl",
        className
      )}
    >
      <div aria-hidden className="flex h-8 items-center gap-3 border-b border-copper-100 bg-[#F6F2EE] px-3 sm:h-11 sm:px-4">
        <span className="flex gap-1.5">
          {[0, 1, 2].map((i) => (
            <span key={i} className="size-2 rounded-full bg-[#CFC5BC] sm:size-2.5" />
          ))}
        </span>
        <span className="mx-auto flex h-5 w-[46%] items-center justify-center gap-1.5 rounded-full bg-white text-[0.625rem] font-medium text-serve sm:h-7 sm:text-xs">
          <Lock className="size-2.5 sm:size-3" />
          tohzawasho.com
        </span>
        <span className="w-9 sm:w-11" />
      </div>
      <Image src={screen.src} width={screen.width} height={screen.height} alt={screen.alt} sizes={sizes} className="h-auto w-full" />
    </div>
  );
}
