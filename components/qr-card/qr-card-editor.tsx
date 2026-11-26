"use client";

// "Customize QR card": the owner picks the look of the printed table card and sees it change as they go.
// What may change is small on purpose (see lib/qr-card/style.ts): three colours, a font set, a border and
// the name's case. The card's content and order, the QR code and the Toh Zawa Sho footer stay as they are.

import { useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import toast from "react-hot-toast";
import { AlertTriangle, Check, Loader2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ColorField } from "@/components/qr-card/color-picker";
import { getQrCardEditorData, saveQrCardStyle, type QrCardEditorData } from "@/lib/actions/qr-card/actions";
import { generateQRCodeTemplate, renderBorderSample } from "@/lib/utils/qr-template-generator";
import { sampleFamily } from "@/lib/qr-card/fonts";
import {
  DEFAULT_QR_CARD_STYLE,
  QR_CARD_BORDERS,
  QR_CARD_BORDER_LABELS,
  QR_CARD_FONT_CATEGORY_LABELS,
  QR_CARD_FONT_IDS,
  QR_CARD_FONT_INFO,
  QR_CARD_TEXT_FONT_IDS,
  QR_CARD_THEMES,
  derivePalette,
  ensureContrast,
  isDefaultStyle,
  readableOn,
  styleWarnings,
  type QrCardFontCategory,
  type QrCardFontId,
  type QrCardStyle,
} from "@/lib/qr-card/style";

const SAMPLE_MENU_URL = "https://tohzawasho.com/t/preview";
const ACCENT_SWATCHES = ["#C97F4F", "#B83A3A", "#D98E1F", "#2F7D5B", "#2F6FA8", "#8A4B8F", "#1F1D1B"];
const BACKGROUND_SWATCHES = ["#FFFFFF", "#FFF8F0", "#FBF4E8", "#F2F6F2", "#EEF4FA", "#FFF1F1", "#1F1D1B"];
const TEXT_SWATCHES = ["#0F0F0F", "#3B2A1C", "#1F3D2E", "#1E3A5F", "#FFFFFF"];

const CATEGORY_ORDER: QrCardFontCategory[] = ["sans", "rounded", "serif", "display"];

/** A scrolling list of fonts, each shown in itself, with "Standard" (the designed font) first. */
function FontPicker({
  label,
  value,
  onChange,
  ids,
  weight,
}: {
  label: string;
  value: QrCardFontId | null;
  onChange: (id: QrCardFontId | null) => void;
  ids: readonly QrCardFontId[];
  weight: number;
}) {
  const tile =
    "flex min-h-14 w-full flex-col items-start justify-center rounded-md border px-3 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary-strong aria-pressed:bg-accent";
  return (
    <div role="group" aria-label={label} className="max-h-64 space-y-3 overflow-y-auto rounded-lg border p-2">
      <button type="button" aria-pressed={value === null} onClick={() => onChange(null)} className={tile}>
        <span className="text-sm font-medium">Standard</span>
        <span className="text-xs text-muted-foreground">The font the card was designed with</span>
      </button>
      {CATEGORY_ORDER.map((cat) => {
        const inCat = ids.filter((id) => QR_CARD_FONT_INFO[id].category === cat);
        if (inCat.length === 0) return null;
        return (
          <div key={cat} className="space-y-1.5">
            <p className="px-1 text-xs font-medium text-muted-foreground">{QR_CARD_FONT_CATEGORY_LABELS[cat]}</p>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {inCat.map((id) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={value === id}
                  onClick={() => onChange(id)}
                  className={tile}
                >
                  <span className="text-lg leading-tight" style={{ fontFamily: sampleFamily(id), fontWeight: weight }}>
                    The Old Factory 12
                  </span>
                  <span className="text-xs text-muted-foreground">{QR_CARD_FONT_INFO[id].label}</span>
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** The small border pictures for the picker, drawn once per pair of colours while the editor is open. */
function useBorderSamples(open: boolean, colour: string, background: string): Record<string, string> {
  return useMemo(() => {
    if (!open || typeof document === "undefined") return {};
    return Object.fromEntries(QR_CARD_BORDERS.map((b) => [b, renderBorderSample(b, colour, background, 88)]));
  }, [open, colour, background]);
}

export function QrCardEditor({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [loaded, setLoaded] = useState<QrCardEditorData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saved, setSaved] = useState<QrCardStyle>(DEFAULT_QR_CARD_STYLE);
  const [draft, setDraft] = useState<QrCardStyle>(DEFAULT_QR_CARD_STYLE);
  const [preview, setPreview] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const sampleQr = useRef<string | null>(null);

  // Load the saved look each time the editor opens.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoaded(null);
    setLoadError(null);
    setPreview(null);
    (async () => {
      const result = await getQrCardEditorData();
      if (cancelled) return;
      if (result.success && result.data) {
        setLoaded(result.data);
        setSaved(result.data.style);
        setDraft(result.data.style);
      } else {
        setLoadError(result.error ?? "Could not load the QR card style.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Redraw the preview a moment after each change.
  useEffect(() => {
    if (!open || !loaded) return;
    let cancelled = false;
    setPreviewing(true);
    const timer = setTimeout(async () => {
      try {
        sampleQr.current ??= await QRCode.toDataURL(SAMPLE_MENU_URL, {
          width: 800,
          margin: 2,
          color: { dark: "#000000", light: "#FFFFFF" },
          errorCorrectionLevel: "H",
        });
        const url = await generateQRCodeTemplate(
          {
            restaurantName: loaded.restaurantName,
            tableNumber: "T1",
            qrCodeDataUrl: sampleQr.current,
            menuUrl: SAMPLE_MENU_URL,
            logoUrl: loaded.logoUrl,
            style: draft,
          },
          { scale: 0.8 },
        );
        if (!cancelled) setPreview(url);
      } catch (error) {
        console.error("Error drawing the QR card preview:", error);
      } finally {
        if (!cancelled) setPreviewing(false);
      }
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, loaded, draft]);

  const set = (patch: Partial<QrCardStyle>) => setDraft((d) => ({ ...d, ...patch }));
  const palette = derivePalette(draft);
  const warnings = styleWarnings(draft);
  const changed = JSON.stringify(draft) !== JSON.stringify(saved);
  // The little border pictures are drawn in a colour that can be seen on the card colour, so they can be told
  // apart even when the accent is almost the same as the background. The big preview keeps the real colours.
  const sampleColour = ensureContrast(palette.accent, palette.background, 3);
  const samplesAdjusted = sampleColour !== palette.accent;
  const borderSamples = useBorderSamples(open, sampleColour, palette.background);
  const autoText = draft.text === null;

  const save = async () => {
    setSaving(true);
    try {
      const result = await saveQrCardStyle(draft);
      if (result.success && result.style) {
        setSaved(result.style);
        setDraft(result.style);
        toast.success("QR card saved. New cards you print will use it.");
        onOpenChange(false);
      } else {
        toast.error(result.error ?? "Could not save the QR card.");
      }
    } catch {
      // The request itself failed (for example the connection dropped). The draft stays as it is so the
      // owner can try again, and the buttons are released below.
      toast.error("Could not reach the server, so the QR card was not saved. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  const section = "space-y-2.5";
  const heading = "text-sm font-semibold";

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="flex max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-5xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b px-5 py-4 text-left">
          <DialogTitle>Customize QR card</DialogTitle>
          <DialogDescription>
            Choose how the card you print for each table looks. The words, their order, the QR code and the Toh Zawa
            Sho footer stay the same.
          </DialogDescription>
        </DialogHeader>

        {loadError ? (
          <p role="alert" className="p-6 text-sm text-destructive">
            {loadError}
          </p>
        ) : !loaded ? (
          <div className="flex items-center justify-center gap-2 p-16 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-[minmax(0,1fr)_340px] md:overflow-hidden">
            {/* Preview first on a phone, on the right on a computer */}
            <div className="order-first border-b bg-muted/50 p-4 md:order-last md:overflow-y-auto md:border-b-0 md:border-l">
              <div className="mx-auto w-full max-w-[260px] md:sticky md:top-0 md:max-w-none">
                <div className="relative overflow-hidden rounded-md border bg-white shadow-sm">
                  {preview ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={preview} alt="Preview of the QR card for table T1" className="block h-auto w-full" />
                  ) : (
                    <div className="aspect-[1055/1490] w-full animate-pulse bg-muted" />
                  )}
                  {previewing && preview ? (
                    <span className="absolute right-2 top-2 rounded-full bg-background/90 p-1 shadow">
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      <span className="sr-only">Updating the preview</span>
                    </span>
                  ) : null}
                </div>
                <p className="mt-2 text-center text-xs text-muted-foreground">
                  Table T1 as an example. Printed at A6 (105 × 148 mm).
                </p>
                {/* Warnings sit right under the preview so they are seen while the card is being changed */}
                <ul className="mt-3 space-y-1.5" aria-live="polite">
                  {warnings.map((w) => (
                    <li
                      key={w}
                      role="status"
                      className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900"
                    >
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      {w}
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="space-y-6 p-5 md:overflow-y-auto">
              {/* Themes */}
              <div className={section}>
                <h3 className={heading}>Start from a theme</h3>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Colour themes">
                  {QR_CARD_THEMES.map((t) => {
                    const active =
                      draft.background.toUpperCase() === t.background && draft.accent.toUpperCase() === t.accent;
                    return (
                      <button
                        key={t.name}
                        type="button"
                        aria-pressed={active}
                        onClick={() => set({ background: t.background, accent: t.accent })}
                        className="flex min-h-11 items-center gap-2 rounded-full border px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary-strong aria-pressed:bg-accent"
                      >
                        <span
                          aria-hidden="true"
                          className="relative h-6 w-6 overflow-hidden rounded-full border border-black/15"
                          style={{ background: t.background }}
                        >
                          <span className="absolute inset-y-0 right-0 w-1/2" style={{ background: t.accent }} />
                        </span>
                        {t.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Colours */}
              <div className={section}>
                <h3 className={heading}>Colours</h3>
                <p className="text-xs text-muted-foreground">
                  Three colours is all a card needs. The accent colours the frame, the table number, the lines, the
                  step numbers and a soft tint behind the icons.
                </p>
                <ColorField
                  label="Background"
                  hint="The colour of the card"
                  value={draft.background}
                  onChange={(background) => set({ background })}
                  swatches={BACKGROUND_SWATCHES}
                />
                <ColorField
                  label="Accent"
                  hint="Frame, table number, lines, step numbers"
                  value={draft.accent}
                  onChange={(accent) => set({ accent })}
                  swatches={ACCENT_SWATCHES}
                />
                <ColorField
                  label="Text"
                  hint={autoText ? "Automatic: black or white, whichever reads best" : "Your own text colour"}
                  value={draft.text ?? readableOn(draft.background)}
                  onChange={(text) => set({ text })}
                  swatches={TEXT_SWATCHES}
                />
                {!autoText ? (
                  <button
                    type="button"
                    onClick={() => set({ text: null })}
                    className="text-sm text-primary-ink underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Use automatic text colour
                  </button>
                ) : null}
              </div>

              {/* Fonts */}
              <div className={section}>
                <h3 className={heading}>Fonts</h3>
                <p className="text-xs text-muted-foreground">Free Google fonts. Pick one for the titles and one for the smaller text.</p>
                <p className="text-xs font-medium">Title font</p>
                <p className="-mt-1.5 text-xs text-muted-foreground">Restaurant name, TABLE, table number, HOW TO USE</p>
                <FontPicker
                  label="Title font"
                  value={draft.titleFont}
                  onChange={(titleFont) => set({ titleFont })}
                  ids={QR_CARD_FONT_IDS}
                  weight={700}
                />
                <p className="pt-1 text-xs font-medium">Text font</p>
                <p className="-mt-1.5 text-xs text-muted-foreground">Step labels, the help line and the footer lines</p>
                <FontPicker
                  label="Text font"
                  value={draft.textFont}
                  onChange={(textFont) => set({ textFont })}
                  ids={QR_CARD_TEXT_FONT_IDS}
                  weight={500}
                />
              </div>

              {/* Border */}
              <div className={section}>
                <h3 className={heading}>Border</h3>
                {samplesAdjusted ? (
                  <p className="text-xs text-muted-foreground">
                    The small pictures are shown darker or lighter than your accent so you can tell the borders apart. The
                    card preview shows the real colour.
                  </p>
                ) : null}
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" role="group" aria-label="Border">
                  {QR_CARD_BORDERS.map((b) => (
                    <button
                      key={b}
                      type="button"
                      aria-pressed={draft.border === b}
                      onClick={() => set({ border: b })}
                      className="flex min-h-[130px] flex-col items-center justify-start gap-1.5 rounded-lg border p-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary-strong aria-pressed:bg-accent"
                    >
                      {borderSamples[b] ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={borderSamples[b]}
                          alt=""
                          className="h-[100px] w-auto rounded-sm border border-black/10"
                        />
                      ) : (
                        <span className="h-[100px] w-[71px] rounded-sm bg-muted" />
                      )}
                      <span className="text-center text-[11px] leading-tight text-muted-foreground">
                        {QR_CARD_BORDER_LABELS[b]}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Name style */}
              <div className={section}>
                <h3 className={heading}>Restaurant name</h3>
                <div className="grid grid-cols-2 gap-2" role="group" aria-label="Restaurant name style">
                  {(
                    [
                      ["upper", "UPPERCASE"],
                      ["title", "Title Case"],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={draft.nameCase === value}
                      onClick={() => set({ nameCase: value })}
                      className="flex min-h-11 items-center justify-center gap-2 rounded-lg border px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary-strong aria-pressed:bg-accent"
                    >
                      {draft.nameCase === value ? <Check className="h-4 w-4" aria-hidden="true" /> : null}
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        <DialogFooter className="flex-row flex-wrap items-center justify-between gap-2 border-t px-5 py-3 sm:justify-between">
          <Button
            type="button"
            variant="ghost"
            disabled={saving || !loaded || isDefaultStyle(draft)}
            onClick={() => setDraft(DEFAULT_QR_CARD_STYLE)}
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            Back to standard
          </Button>
          <div className="flex gap-2">
            <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="button" disabled={saving || !loaded || !changed} onClick={save}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
              Save card
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
