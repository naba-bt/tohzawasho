import Image from "next/image";

import { cn } from "@/lib/utils";
import type { Screen } from "./screens";

// The same proportions as the 3D devices (story-scene.ts), so the swap from picture to scene is hard to notice.
const FRAMES = {
  phone: { aspect: "494 / 1032", radius: "12.5% / 6%", inset: "1.55% 3.24%", screenRadius: "11.3% / 5.2%" },
  tablet: { aspect: "1048 / 743", radius: "2.6% / 3.7%", inset: "3.23% 2.29%", screenRadius: "1.6% / 2.3%" },
} as const;

/**
 * A device around a real screen. Sizes are in percent, so a frame looks the same at any width: give it a width and it does
 * the rest.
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
      className={cn("relative bg-serve-strong shadow-[0_24px_48px_-16px_rgb(31_26_23/0.45)]", className)}
      style={{ aspectRatio: f.aspect, borderRadius: f.radius }}
    >
      <div className="absolute overflow-hidden bg-white" style={{ inset: f.inset, borderRadius: f.screenRadius }}>
        {children}
      </div>
    </div>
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

/** A laptop page: no frame, only an edge and a shadow. */
export function PagePicture({ screen, sizes, className }: { screen: Screen; sizes: string; className?: string }) {
  return (
    <Image
      src={screen.src}
      width={screen.width}
      height={screen.height}
      alt={screen.alt}
      sizes={sizes}
      className={cn(
        "h-auto w-full rounded-xl border border-copper-200 shadow-[0_20px_40px_-20px_rgb(70_41_15/0.35)]",
        className
      )}
    />
  );
}
