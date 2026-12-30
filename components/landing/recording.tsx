"use client";

import { Pause, Play } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";
import { BrowserBars } from "./device-frames";
import type { Screen } from "./screens";

interface Clip {
  kind: "phone" | "tablet";
  src: string;
  poster: Screen;
}

const RecordingContext = createContext<(el: HTMLVideoElement | null) => void>(() => {});

/**
 * One or more silent recordings that play together, with one button. Nothing is downloaded until they are on screen, and they
 * wait for the button when the visitor asks for less motion or less data. Off screen they pause.
 */
export function Recording({
  label,
  className,
  buttonClassName,
  children,
}: {
  /** What the recording shows, for the button: "the kitchen recording". */
  label: string;
  className?: string;
  buttonClassName?: string;
  children: React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const videos = useRef(new Set<HTMLVideoElement>());
  const [playing, setPlaying] = useState(false);
  /** The visitor's own choice wins over the automatic start. */
  const choice = useRef<"play" | "pause" | null>(null);
  /** The same as `playing`, for the event handlers below. */
  const running = useRef(false);
  /** The timer that starts the recordings again. */
  const rest = useRef(0);

  const register = useCallback((el: HTMLVideoElement | null) => {
    if (el) videos.current.add(el);
  }, []);

  const play = useCallback(() => {
    running.current = true;
    setPlaying(true);
    videos.current.forEach((v) => void v.play().catch(() => setPlaying(false)));
  }, []);
  const pause = useCallback(() => {
    running.current = false;
    window.clearTimeout(rest.current);
    setPlaying(false);
    videos.current.forEach((v) => v.pause());
  }, []);

  useEffect(() => {
    const all = videos.current;
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches || !!connection?.saveData;

    // Two recordings of the same moment stay together: when the longest ends, all start again after a short rest.
    const onEnded = () => {
      if (!running.current || ![...all].every((v) => v.ended)) return;
      window.clearTimeout(rest.current);
      rest.current = window.setTimeout(() => {
        all.forEach((v) => {
          v.currentTime = 0;
          void v.play().catch(() => {});
        });
      }, 1200);
    };
    all.forEach((v) => v.addEventListener("ended", onEnded));

    const seen = new IntersectionObserver(
      ([entry]) => {
        const wanted = choice.current ? choice.current === "play" : !calm;
        if (entry.isIntersecting && wanted) play();
        else if (!entry.isIntersecting) pause();
      },
      { threshold: 0.35 }
    );
    if (box.current) seen.observe(box.current);
    return () => {
      window.clearTimeout(rest.current);
      seen.disconnect();
      all.forEach((v) => v.removeEventListener("ended", onEnded));
    };
  }, [play, pause]);

  return (
    <RecordingContext.Provider value={register}>
      <div ref={box} className={className}>
        {children}
        <button
          type="button"
          onClick={() => {
            choice.current = playing ? "pause" : "play";
            if (playing) pause();
            else play();
          }}
          className={cn(
            "mt-4 inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-medium text-copper-800 transition-colors hover:bg-copper-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
            buttonClassName
          )}
        >
          {playing ? <Pause aria-hidden className="size-4" /> : <Play aria-hidden className="size-4" />}
          {playing ? "Pause" : "Play"} {label}
        </button>
      </div>
    </RecordingContext.Provider>
  );
}

export function RecordingVideo({ clip }: { clip: Clip }) {
  const register = useContext(RecordingContext);
  return (
    <BrowserBars kind={clip.kind}>
      <video
        ref={register}
        src={clip.src}
        poster={clip.poster.src}
        width={clip.poster.width}
        height={clip.poster.height}
        aria-label={clip.poster.alt}
        muted
        playsInline
        disablePictureInPicture
        preload="none"
        className="h-full w-full object-cover object-top"
      />
    </BrowserBars>
  );
}
