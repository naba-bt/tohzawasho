"use client";

import { useEffect, useRef, useState } from "react";
import { AlignJustify, ChevronLeft, Copy, ExternalLink, GripVertical, Info, RotateCw, Signal, Wifi, BatteryFull, X } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";

// A modern iPhone: a 393 x 852 screen inside a 12px bezel. The page inside is laid out at the real width
// of a phone, then the whole phone is scaled down to fit the space it has.
const SCREEN_W = 393;
const SCREEN_H = 852;
const BEZEL = 12;
const PHONE_W = SCREEN_W + BEZEL * 2;
const PHONE_H = SCREEN_H + BEZEL * 2;
const STATUS_BAR_H = 54;

function PhoneFrame({ version, note, onDismissNote }: { version: string; note: boolean; onDismissNote: () => void }) {
  const host = typeof window === "undefined" ? "" : window.location.host;
  return (
    <div className="relative rounded-[3.5rem] bg-neutral-900 shadow-xl ring-1 ring-black/50" style={{ width: PHONE_W, height: PHONE_H, padding: BEZEL }}>
      {/* The side buttons. */}
      <span aria-hidden className="absolute -left-[3px] top-[120px] h-8 w-[3px] rounded-l bg-neutral-700" />
      <span aria-hidden className="absolute -left-[3px] top-[180px] h-14 w-[3px] rounded-l bg-neutral-700" />
      <span aria-hidden className="absolute -left-[3px] top-[250px] h-14 w-[3px] rounded-l bg-neutral-700" />
      <span aria-hidden className="absolute -right-[3px] top-[200px] h-24 w-[3px] rounded-r bg-neutral-700" />

      <div className="relative h-full w-full overflow-hidden rounded-[2.75rem] bg-screen">
        {/* The guest menu: the page a scan opens, in a frame of its own. */}
        <iframe
          key={version}
          src="/menu-preview"
          title="The menu a guest sees after scanning a table's QR code"
          className="absolute inset-x-0 block w-full border-0"
          style={{ top: STATUS_BAR_H, height: SCREEN_H - STATUS_BAR_H }}
        />

        {/* Top: the phone's status bar and the Dynamic Island. */}
        <div
          aria-hidden
          className="absolute inset-x-0 top-0 z-10 flex items-center justify-between bg-screen px-8 pt-1"
          style={{ height: STATUS_BAR_H }}
        >
          <span className="w-16 text-[17px] font-semibold tracking-tight text-neutral-900">9:41</span>
          <span className="flex w-16 items-center justify-end gap-1 text-neutral-900">
            <Signal className="h-4 w-4" strokeWidth={2.5} />
            <Wifi className="h-4 w-4" strokeWidth={2.5} />
            <BatteryFull className="h-5 w-5" strokeWidth={2} />
          </span>
        </div>
        <span aria-hidden className="absolute left-1/2 top-[11px] z-20 h-[37px] w-[126px] -translate-x-1/2 rounded-full bg-black" />

        {/* A short note on the screen, shown the first time and again after a long break: what this phone is. */}
        {note && (
          <div
            role="status"
            className="absolute inset-x-4 z-20 flex items-start gap-3 rounded-2xl bg-neutral-900/90 p-3 text-white shadow-lg backdrop-blur-sm"
            style={{ top: STATUS_BAR_H + 8 }}
          >
            <Info className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" aria-hidden="true" />
            <p className="flex-1 text-[14px] leading-snug">
              This is what guests see after scanning a table&apos;s QR code. Ordering is off here.
            </p>
            <button
              type="button"
              onClick={onDismissNote}
              aria-label="Dismiss"
              className="-mr-1 -mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-neutral-300 hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Bottom: the browser. Back, the address, and the tabs button. */}
        <div
          aria-hidden
          className="absolute inset-x-0 bottom-0 z-10 flex items-center gap-2 bg-gradient-to-t from-screen via-screen/95 to-transparent px-4 pb-7 pt-6"
        >
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/90 text-neutral-800 shadow ring-1 ring-black/10">
            <ChevronLeft className="h-5 w-5" />
          </span>
          <span className="flex h-11 min-w-0 flex-1 items-center gap-3 rounded-full bg-white/90 px-4 text-neutral-900 shadow ring-1 ring-black/10">
            <AlignJustify className="h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate text-center text-[15px] font-medium">{host || "tohzawasho.com"}</span>
            <RotateCw className="h-4 w-4 shrink-0" />
          </span>
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/90 text-neutral-800 shadow ring-1 ring-black/10">
            <Copy className="h-4 w-4" />
          </span>
          <span className="absolute inset-x-0 bottom-2 mx-auto h-1 w-32 rounded-full bg-neutral-900" />
        </div>
      </div>
    </div>
  );
}

// The Preview button for the Menu page, and the floating phone it opens: the real guest menu, like the
// preview window in a design tool. A dark toolbar sits above the phone. The toolbar is the handle: drag it
// to put the phone anywhere. Pull a corner of the phone to resize; it keeps its true shape and the page
// inside scales with it. There is no backdrop, so the Menu page stays usable: change a dish and watch the
// phone follow. Reload, open in a new tab and close are on the toolbar (Escape closes too), and it opens
// where and how big it was left. The phone is a frame of its own, so tapping inside it never changes the
// Menu page. `version` changes whenever the menu does, which reloads the phone.
type Spot = { x: number; y: number; s: number }; // top-left corner and scale (1 = a real phone)
type Grab = "move" | "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se";

const TOOLBAR_H = 44;
const GAP = 10;
const EDGE = 8;
const MIN_SCALE = 0.62;
const SPOT_KEY = "tzs-menu-preview-spot-v2";

// The largest the phone can be and still fit in the window with its toolbar.
function maxScale(): number {
  return Math.max(
    MIN_SCALE,
    Math.min((window.innerWidth - EDGE * 2) / PHONE_W, (window.innerHeight - EDGE * 2 - TOOLBAR_H - GAP) / PHONE_H),
  );
}

// Keeps the phone and its toolbar inside the window.
function fit(b: Spot): Spot {
  const s = Math.min(Math.max(b.s, MIN_SCALE), maxScale());
  const w = PHONE_W * s;
  const h = TOOLBAR_H + GAP + PHONE_H * s;
  const x = Math.round(Math.min(Math.max(b.x, EDGE), window.innerWidth - w - EDGE));
  const y = Math.round(Math.min(Math.max(b.y, EDGE), window.innerHeight - h - EDGE));
  return { x, y, s };
}

// A first size that suits the window: tall on a big screen, never more than a real phone.
function firstScale(): number {
  return Math.min(1, (window.innerHeight * 0.84 - TOOLBAR_H - GAP) / PHONE_H);
}

function savedSpot(): Spot | null {
  try {
    const raw = JSON.parse(window.localStorage.getItem(SPOT_KEY) ?? "null");
    if (raw && [raw.x, raw.y, raw.s].every((n: unknown) => typeof n === "number" && Number.isFinite(n))) {
      return fit(raw as Spot);
    }
  } catch {
    // Storage unavailable or unreadable: open in the default place.
  }
  return null;
}

// Every side of the phone resizes it, and so does every corner. The edges are strips along the whole side;
// the corners sit on top of them. All of them keep the phone's shape.
const RESIZE_HANDLES: Array<{ grab: Grab; className: string }> = [
  { grab: "n", className: "inset-x-5 -top-1.5 h-3 cursor-ns-resize" },
  { grab: "s", className: "inset-x-5 -bottom-1.5 h-3 cursor-ns-resize" },
  { grab: "e", className: "inset-y-5 -right-1.5 w-3 cursor-ew-resize" },
  { grab: "w", className: "inset-y-5 -left-1.5 w-3 cursor-ew-resize" },
  { grab: "nw", className: "-left-2 -top-2 h-6 w-6 cursor-nwse-resize z-20" },
  { grab: "ne", className: "-right-2 -top-2 h-6 w-6 cursor-nesw-resize z-20" },
  { grab: "sw", className: "-bottom-2 -left-2 h-6 w-6 cursor-nesw-resize z-20" },
  { grab: "se", className: "-bottom-2 -right-2 h-6 w-6 cursor-nwse-resize z-20" },
];

// A phone with a play triangle on its screen: "run the menu on a phone". Drawn like the other icons
// (24 grid, 2px round strokes, current colour).
function PhonePlayIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <rect x="4.5" y="2" width="15" height="20" rx="3.5" />
      <path d="M10 8.5v7L16 12z" fill="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

// The note on the phone ("This is what guests see...") shows the first time the preview is opened, and
// again when it has been a week since it last showed: long enough that the reminder is welcome, short
// enough that closing and reopening the same day never repeats it. Logging out does not bring it back,
// because the owner still knows what the preview is.
const NOTE_KEY = "tzs-menu-preview-note-at";
const NOTE_EVERY_MS = 7 * 24 * 60 * 60 * 1000;
const NOTE_SECONDS = 7;

function noteDue(): boolean {
  try {
    const last = Number(window.localStorage.getItem(NOTE_KEY));
    if (last && Date.now() - last < NOTE_EVERY_MS) return false;
    window.localStorage.setItem(NOTE_KEY, String(Date.now()));
    return true;
  } catch {
    return false; // Without storage it cannot tell, so it stays quiet; the info button is still there.
  }
}

const toolButton =
  "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-neutral-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70";

export function MenuPreviewButton({ version }: { version: string }) {
  const [open, setOpen] = useState(false);
  const [spot, setSpot] = useState<Spot>({ x: 0, y: 0, s: 0.8 });
  const [busy, setBusy] = useState(false); // being moved or resized
  const [reloads, setReloads] = useState(0);
  const [note, setNote] = useState(false); // the note on the phone's screen
  const button = useRef<HTMLButtonElement | null>(null);
  const grab = useRef<{ kind: Grab; px: number; py: number; start: Spot } | null>(null);

  // Opens under the button the first time, and where it was left after that.
  const toggle = () => {
    if (!open) {
      setNote(noteDue());
      const saved = savedSpot();
      if (saved) {
        setSpot(saved);
      } else if (button.current) {
        const r = button.current.getBoundingClientRect();
        const s = Math.min(firstScale(), (window.innerHeight - r.bottom - 24 - TOOLBAR_H - GAP) / PHONE_H);
        const scale = Math.max(MIN_SCALE, s);
        setSpot(fit({ x: r.right - PHONE_W * scale, y: r.bottom + 8, s: scale }));
      }
    }
    setOpen(!open);
  };

  // The note fades after a few seconds. The info button on the toolbar brings it back any time.
  useEffect(() => {
    if (!open || !note) return;
    const timer = window.setTimeout(() => setNote(false), NOTE_SECONDS * 1000);
    return () => window.clearTimeout(timer);
  }, [open, note]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // Escape closes the preview, unless something else (the Add dish drawer, a confirmation) is open: then it
      // is meant for that, not for the preview behind it.
      if (e.key === "Escape" && !document.querySelector('[role="dialog"]:not(#menu-preview-panel)')) {
        setOpen(false);
        button.current?.focus();
      }
    };
    // A smaller window pulls the phone back inside it.
    const onResize = () => setSpot((b) => fit(b));
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  const begin = (e: React.PointerEvent<HTMLElement>, kind: Grab) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    grab.current = { kind, px: e.clientX, py: e.clientY, start: spot };
    setBusy(true);
  };

  const drag = (e: React.PointerEvent<HTMLElement>) => {
    const g = grab.current;
    if (!g) return;
    const dx = e.clientX - g.px;
    const dy = e.clientY - g.py;
    const s0 = g.start;
    if (g.kind === "move") {
      setSpot(fit({ ...s0, x: s0.x + dx, y: s0.y + dy }));
      return;
    }
    // Pulling a side or corner outward makes the phone bigger, pushing it in makes it smaller, and the
    // phone keeps its shape. sx and sy say which way each axis grows: 1 = right or down, -1 = left or
    // up, 0 = that axis is not being pulled (a top or bottom edge has no sx).
    const sx = g.kind.includes("e") ? 1 : g.kind.includes("w") ? -1 : 0;
    const sy = g.kind.includes("s") ? 1 : g.kind.includes("n") ? -1 : 0;
    const pulls = [sx ? (dx * sx) / PHONE_W : null, sy ? (dy * sy) / PHONE_H : null].filter((n): n is number => n !== null);
    const raw = s0.s + pulls.reduce((a, b) => a + b, 0) / pulls.length;

    // The opposite side stays where it is, so the phone stops growing at the window's edge instead of
    // jumping. A top or bottom edge grows about the middle of the phone sideways.
    const w0 = PHONE_W * s0.s;
    const h0 = PHONE_H * s0.s;
    const midX = s0.x + w0 / 2;
    const roomX =
      sx > 0
        ? (window.innerWidth - EDGE - s0.x) / PHONE_W
        : sx < 0
          ? (s0.x + w0 - EDGE) / PHONE_W
          : (2 * Math.min(midX - EDGE, window.innerWidth - EDGE - midX)) / PHONE_W;
    const roomY =
      sy < 0
        ? (s0.y + h0 - EDGE) / PHONE_H
        : (window.innerHeight - EDGE - s0.y - TOOLBAR_H - GAP) / PHONE_H;
    const room = Math.min(roomX, roomY, maxScale());
    const s = Math.min(Math.max(raw, MIN_SCALE), Math.max(room, s0.s));

    const w = PHONE_W * s;
    const h = PHONE_H * s;
    const x = sx < 0 ? s0.x + (w0 - w) : sx > 0 ? s0.x : s0.x + (w0 - w) / 2;
    const y = sy < 0 ? s0.y + (h0 - h) : s0.y;
    setSpot(fit({ x, y, s }));
  };

  const release = (e: React.PointerEvent<HTMLElement>) => {
    if (!grab.current) return;
    grab.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
    setBusy(false);
    try {
      window.localStorage.setItem(SPOT_KEY, JSON.stringify(spot));
    } catch {
      // Not remembered; it still works.
    }
  };

  const phoneW = PHONE_W * spot.s;
  const phoneH = PHONE_H * spot.s;

  return (
    <>
      <Button
        ref={button}
        variant="outline"
        size="header"
        // A fixed width, so the button does not change size when its words change.
        className={`hidden w-36 justify-center md:inline-flex ${open ? "bg-muted" : ""}`}
        aria-expanded={open}
        aria-controls="menu-preview-panel"
        onClick={toggle}
      >
        {open ? (
          "Hide preview"
        ) : (
          <>
            <PhonePlayIcon className="h-4 w-4" />
            Preview
          </>
        )}
      </Button>
      {open && (
        <div
          id="menu-preview-panel"
          role="dialog"
          aria-label="Preview of the menu a guest sees"
          className="fixed z-50"
          style={{ left: spot.x, top: spot.y, width: phoneW }}
        >
          {/* The toolbar. Drag it to move the phone. */}
          <div
            onPointerDown={(e) => begin(e, "move")}
            onPointerMove={drag}
            onPointerUp={release}
            onPointerCancel={release}
            title="Drag to move"
            className="flex cursor-grab touch-none select-none items-center gap-1 rounded-2xl bg-neutral-900 px-2 text-white shadow-xl ring-1 ring-white/10 active:cursor-grabbing"
            style={{ height: TOOLBAR_H, marginBottom: GAP }}
          >
            <span className="flex h-8 w-6 shrink-0 items-center justify-center text-neutral-400" aria-hidden="true">
              <GripVertical className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1 truncate text-sm font-medium">Preview</span>
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setNote((n) => !n)}
              aria-label="What is this preview?"
              aria-pressed={note}
              title="What is this?"
              className={toolButton}
            >
              <Info className="h-4 w-4" />
            </button>
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setReloads((n) => n + 1)}
              aria-label="Reload the preview"
              title="Reload"
              className={toolButton}
            >
              <RotateCw className="h-4 w-4" />
            </button>
            <a
              href="/menu-preview"
              target="_blank"
              rel="noopener"
              onPointerDown={(e) => e.stopPropagation()}
              aria-label="Open the preview in a new tab"
              title="Open in a new tab"
              className={toolButton}
            >
              <ExternalLink className="h-4 w-4" />
            </a>
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setOpen(false)}
              aria-label="Close the preview"
              title="Close"
              className={toolButton}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* The phone, scaled to fit. While it is moved or resized it ignores the pointer, so the drag is not lost to it. */}
          <div className="relative" style={{ width: phoneW, height: phoneH }}>
            <div
              className={busy ? "pointer-events-none" : undefined}
              style={{ transform: `scale(${spot.s})`, transformOrigin: "top left", width: PHONE_W, height: PHONE_H }}
            >
              <PhoneFrame version={`${version}-${reloads}`} note={note} onDismissNote={() => setNote(false)} />
            </div>
            {RESIZE_HANDLES.map((h) => (
              <span
                key={h.grab}
                aria-hidden="true"
                title="Drag to resize"
                onPointerDown={(e) => begin(e, h.grab)}
                onPointerMove={drag}
                onPointerUp={release}
                onPointerCancel={release}
                className={`absolute z-10 touch-none ${h.className}`}
              />
            ))}
          </div>
        </div>
      )}
    </>
  );
}
