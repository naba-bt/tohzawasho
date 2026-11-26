"use client";

// A colour field in the style of Figma and Canva: a swatch and hex code that opens a picker (a square for
// shade and brightness, a strip for hue), a hex box, and a row of ready swatches. Used by the QR card editor.

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { hexToRgb, normalizeHex, rgbToHex } from "@/lib/qr-card/style";

type Hsv = { h: number; s: number; v: number }; // h 0..360, s and v 0..1

function hexToHsv(hex: string): Hsv {
  const [r, g, b] = hexToRgb(hex).map((x) => x / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

function hsvToHex({ h, s, v }: Hsv): string {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  const [r, g, b] =
    h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Drag anywhere on `children`' box; reports x and y as 0..1 fractions. */
function useDrag(onMove: (x: number, y: number) => void) {
  const ref = useRef<HTMLDivElement>(null);
  const handle = useCallback(
    (e: React.PointerEvent) => {
      const el = ref.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      onMove(clamp((e.clientX - rect.left) / rect.width, 0, 1), clamp((e.clientY - rect.top) / rect.height, 0, 1));
    },
    [onMove],
  );
  return {
    ref,
    onPointerDown: (e: React.PointerEvent) => {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      handle(e);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) handle(e);
    },
  };
}

export function ColorField({
  label,
  value,
  onChange,
  swatches = [],
  hint,
}: {
  label: string;
  value: string;
  onChange: (hex: string) => void;
  /** Ready colours shown under the picker. */
  swatches?: string[];
  hint?: string;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  // The hue is kept here: a grey or a black has no hue of its own, and dragging would otherwise snap it to red.
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(value));
  const [text, setText] = useState(value);

  // Follow changes made from outside (a theme, a reset) without losing the hue while dragging. What is being
  // typed in the hex field is left alone while it already means the current colour.
  useEffect(() => {
    if (hsvToHex(hsv) !== value) {
      setHsv(hexToHsv(value));
    }
    setText((typed) => (normalizeHex(typed.trim()) === value ? typed : value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const apply = (next: Hsv) => {
    setHsv(next);
    const hex = hsvToHex(next);
    setText(hex);
    onChange(hex);
  };

  // Short codes such as #123 are only expanded when the person finishes (leaves the field or presses Enter);
  // a colour is applied while typing only once all six digits are there.
  const commitText = () => {
    const hex = normalizeHex(text.trim());
    if (hex) {
      setHsv(hexToHsv(hex));
      setText(hex);
      onChange(hex);
    } else {
      setText(value);
    }
  };

  const sv = useDrag((x, y) => apply({ ...hsv, s: x, v: 1 - y }));
  const hue = useDrag((x) => apply({ ...hsv, h: x * 360 }));

  const nudge = (e: React.KeyboardEvent, which: "sv" | "hue") => {
    const step = e.shiftKey ? 0.1 : 0.02;
    const k = e.key;
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(k)) return;
    e.preventDefault();
    if (which === "hue") {
      const dir = k === "ArrowRight" || k === "ArrowUp" ? 1 : -1;
      apply({ ...hsv, h: clamp(hsv.h + dir * step * 360, 0, 360) });
    } else {
      apply({
        ...hsv,
        s: clamp(hsv.s + (k === "ArrowRight" ? step : k === "ArrowLeft" ? -step : 0), 0, 1),
        v: clamp(hsv.v + (k === "ArrowUp" ? step : k === "ArrowDown" ? -step : 0), 0, 1),
      });
    }
  };

  return (
    <div className="rounded-lg border bg-background">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span
          aria-hidden="true"
          className="h-7 w-7 shrink-0 rounded-md border border-black/15"
          style={{ background: value }}
        />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{label}</span>
          {hint ? <span className="block truncate text-xs text-muted-foreground">{hint}</span> : null}
        </span>
        <span className="font-mono text-xs uppercase text-muted-foreground">{value}</span>
        <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
      </button>

      {open ? (
        <div id={panelId} className="space-y-3 border-t p-3">
          <div
            ref={sv.ref}
            onPointerDown={sv.onPointerDown}
            onPointerMove={sv.onPointerMove}
            onKeyDown={(e) => nudge(e, "sv")}
            tabIndex={0}
            role="application"
            aria-label={`${label}: shade and brightness. Use the arrow keys.`}
            className="relative h-40 w-full cursor-crosshair touch-none rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            style={{
              backgroundColor: hsvToHex({ h: hsv.h, s: 1, v: 1 }),
              backgroundImage: "linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, transparent)",
            }}
          >
            <span
              aria-hidden="true"
              className="pointer-events-none absolute h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.4)]"
              style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: value }}
            />
          </div>

          <div
            ref={hue.ref}
            onPointerDown={hue.onPointerDown}
            onPointerMove={hue.onPointerMove}
            onKeyDown={(e) => nudge(e, "hue")}
            tabIndex={0}
            role="slider"
            aria-label={`${label}: hue`}
            aria-valuemin={0}
            aria-valuemax={360}
            aria-valuenow={Math.round(hsv.h)}
            className="relative h-4 w-full cursor-pointer touch-none rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            style={{
              background: "linear-gradient(to right, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%)",
            }}
          >
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.4)]"
              style={{ left: `${(hsv.h / 360) * 100}%`, background: hsvToHex({ h: hsv.h, s: 1, v: 1 }) }}
            />
          </div>

          <label className="flex items-center gap-2 text-sm">
            <span className="w-16 text-muted-foreground">Hex code</span>
            <input
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                const typed = e.target.value.trim();
                if (/^#?[0-9a-fA-F]{6}$/.test(typed)) {
                  const hex = normalizeHex(typed);
                  if (hex) {
                    setHsv(hexToHsv(hex));
                    onChange(hex);
                  }
                }
              }}
              onBlur={commitText}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitText();
                }
              }}
              spellCheck={false}
              autoComplete="off"
              maxLength={9}
              className="h-11 w-full rounded-md border bg-background px-3 font-mono text-sm uppercase focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-9"
            />
          </label>

          {swatches.length > 0 ? (
            <div className="flex flex-wrap gap-2" role="group" aria-label={`${label}: ready colours`}>
              {swatches.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Use ${c}`}
                  aria-pressed={c.toUpperCase() === value.toUpperCase()}
                  onClick={() => {
                    setHsv(hexToHsv(c));
                    onChange(c.toUpperCase());
                  }}
                  className="h-8 w-8 rounded-full border border-black/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 aria-pressed:ring-2 aria-pressed:ring-ring aria-pressed:ring-offset-2"
                  style={{ background: c }}
                />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
