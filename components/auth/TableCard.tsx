import Image from "next/image";

import { DevicePicture } from "@/components/landing/device-frames";
import { SCREENS } from "@/components/landing/screens";

/**
 * The card for the table and the guest's phone. The box around them gives the width. At sign-up both carry the name as it is typed, in the places where
 * the pictures have the demo restaurant's name.
 */
export default function TableCard({ name }: { name?: string }) {
  const words = (name ?? "").trim() || "Your restaurant";
  return (
    <div aria-hidden>
      {/* A box of its own: the paddings are shares of the width above it. */}
      <div className="relative pb-[7%] pr-[24%] pt-2">
        <div className="relative -rotate-2 rounded-lg shadow-[0_2px_4px_rgb(70_41_15/0.12),0_32px_56px_-22px_rgb(70_41_15/0.55)] [container-type:inline-size]">
          <Image
            src={SCREENS.qrCard.src}
            width={SCREENS.qrCard.width}
            height={SCREENS.qrCard.height}
            alt=""
            unoptimized
            className="h-auto w-full rounded-lg"
          />
          {name !== undefined && (
            <span
              className="absolute inset-x-[7%] top-[5.4%] flex h-[7%] items-center justify-center overflow-hidden whitespace-nowrap bg-white font-heading font-extrabold uppercase leading-none text-[#111]"
              // A long name gets smaller letters, as on the printed card, and is cut off only when it would be too small to read.
              style={{ fontSize: `clamp(4cqw, ${(118 / Math.max(words.length, 1)).toFixed(2)}cqw, 9cqw)` }}
            >
              <span className="truncate">{words}</span>
            </span>
          )}
        </div>
        <div className="absolute bottom-0 right-0 w-[38%] [container-type:inline-size]">
          <DevicePicture kind="phone" screen={SCREENS.guestMenu} />
          {name !== undefined && (
            <span className="absolute left-[19.6%] top-[14.1%] flex h-[2.7%] w-[39%] items-center bg-[#fcfffa] font-heading text-[4.3cqw] font-bold leading-none tracking-[-0.02em] text-[#1c1917]">
              <span className="truncate">{words}</span>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
