// lib/utils/qr-template-generator.ts
// The card printed for each table: the restaurant, the table, its QR code, three pictures of how to
// scan it, and the Toh Zawa Sho footer. Nothing the owner can change later (taxes, prices) goes on it,
// so a card never needs reprinting for that.
//
// Drawn on a canvas from the Figma design "Table QR Sign": every position and size below is that
// design's, in its own 1055 x 1490 units (A6 proportions, 105 x 148 mm). What an owner may change is the
// QrCardStyle: three colours, a font set, a border and the name's case. The layout never moves.

import { drawArtBorder } from "./qr-card-border-art";
import { stepIcons, TZS_PLATE_SRC, svgDataUrl } from "./qr-card-art";
import { BRAND_FACE, fontOf, loadFontSet, resolveFontSet, type Face } from "@/lib/qr-card/fonts";
import {
  DEFAULT_QR_CARD_STYLE,
  derivePalette,
  hexToRgb,
  mix,
  ORNATE_BORDERS,
  sanitizeQrCardStyle,
  toTitleCase,
  type QrCardBorder,
  type QrCardStyle,
} from "@/lib/qr-card/style";

export interface QRTemplateData {
  restaurantName: string;
  tableNumber: string;
  qrCodeDataUrl: string;
  menuUrl: string;
  logoUrl?: string;
  /** The restaurant's saved look; the standard card when missing. */
  style?: QrCardStyle;
  // Passed by the caller but not printed: taxes can change, a printed card cannot.
  gstRate?: number;
  serviceChargeRate?: number;
}

export interface QRTemplateOptions {
  /** Pixels per design unit. 2 (the default) is about 510 dpi on a 105 mm wide print; a preview uses less. */
  scale?: number;
}

const WIDTH = 1055;
const HEIGHT = 1490;
const DEFAULT_SCALE = 2;
const CX = 527.5;

// The Toh Zawa Sho footer keeps its own colour whatever the owner chooses.
const BRAND_COPPER = "#C97F4F";

function loadImage(src: string, crossOrigin = false): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    if (crossOrigin) img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

// The logo is stored on another site (Supabase storage). Drawn straight onto a canvas, an image from
// another site that does not send CORS headers would block the card from being saved, so it is fetched
// through the app's own image route instead, which is same-origin. A direct load is the fallback.
async function loadLogo(url: string): Promise<HTMLImageElement | null> {
  if (!/^https?:\/\//.test(url)) return loadImage(url);
  const viaApp = await loadImage(`/_next/image?url=${encodeURIComponent(url)}&w=256&q=90`);
  return viaApp ?? loadImage(url, true);
}

// The colour at the logo's corner, to fill the round badge behind it. White when the corner is see-through
// or cannot be read (a picture from another site that blocks reading its pixels).
function edgeColour(img: HTMLImageElement): string {
  try {
    const c = document.createElement("canvas");
    c.width = 1;
    c.height = 1;
    const g = c.getContext("2d");
    if (!g) return "#FFFFFF";
    g.drawImage(img, 0, 0, 1, 1, 0, 0, 1, 1);
    const [r, gr, b, a] = g.getImageData(0, 0, 1, 1).data;
    return a < 200 ? "#FFFFFF" : `rgb(${r}, ${gr}, ${b})`;
  } catch {
    return "#FFFFFF";
  }
}

function setSpacing(ctx: CanvasRenderingContext2D, px: number) {
  // Not in every browser; the card still reads fine without it.
  if ("letterSpacing" in ctx) (ctx as { letterSpacing: string }).letterSpacing = `${px}px`;
}

// Words wrapped to lines no wider than maxWidth; a single word too wide stays whole (the caller
// shrinks the font for that).
function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

// The largest size (down to min) at which the text fits in maxLines lines of maxWidth. Letter spacing is
// a fraction of the font size (em), as in the design.
function fitFont(
  ctx: CanvasRenderingContext2D,
  text: string,
  face: Face,
  size: number,
  min: number,
  maxWidth: number,
  maxLines: number,
  spacingEm = 0,
): { size: number; lines: string[]; fits: boolean } {
  for (let s = size; s >= min; s -= 1) {
    ctx.font = fontOf(face, s);
    setSpacing(ctx, spacingEm * s);
    const lines = wrap(ctx, text, maxWidth);
    if (lines.length <= maxLines && lines.every((l) => ctx.measureText(l).width <= maxWidth)) {
      setSpacing(ctx, 0);
      return { size: s, lines, fits: true };
    }
  }
  ctx.font = fontOf(face, min);
  setSpacing(ctx, spacingEm * min);
  const lines = wrap(ctx, text, maxWidth).slice(0, maxLines);
  setSpacing(ctx, 0);
  return { size: min, lines, fits: false };
}

// The QR image comes with its own white margin. Find the box the dark squares actually fill, so the card
// can set the padding itself, as the design does, instead of stacking two margins.
function codeBounds(img: HTMLImageElement): { x: number; y: number; size: number } {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const cctx = c.getContext("2d", { willReadFrequently: true });
  if (!cctx) return { x: 0, y: 0, size: Math.min(w, h) };
  cctx.drawImage(img, 0, 0);
  const { data } = cctx.getImageData(0, 0, w, h);
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (data[i + 3] > 128 && data[i] < 128 && data[i + 1] < 128 && data[i + 2] < 128) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return { x: 0, y: 0, size: Math.min(w, h) };
  return { x: minX, y: minY, size: Math.max(maxX - minX, maxY - minY) + 1 };
}

// Text centred on `x` with a baseline at `y`. Letter spacing adds a gap after the last letter too, so the
// text is nudged by half of it to look centred.
function centred(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  font: string,
  color: string,
  spacing = 0,
) {
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  setSpacing(ctx, spacing);
  ctx.fillText(text, x + spacing / 2, y);
  setSpacing(ctx, 0);
}

// The frame, drawn inside the same 36 to 1019 by 36 to 1454 box whatever the style, so nothing inside ever
// moves. Every style is a variation of the base design's frame (a line in the accent colour around the card).
const X0 = 36;
const Y0 = 36;
const X1 = WIDTH - 36;
const Y1 = HEIGHT - 36;

// The editor's small pictures draw the same frames with thicker strokes, so thin lines still show.
let BOOST = 1;
const lw = (n: number) => n * BOOST;

function strokeRect(ctx: CanvasRenderingContext2D, inset: number, radius: number, width: number) {
  ctx.lineWidth = lw(width);
  ctx.beginPath();
  if (radius > 0) ctx.roundRect(inset, inset, WIDTH - inset * 2, HEIGHT - inset * 2, radius);
  else ctx.rect(inset, inset, WIDTH - inset * 2, HEIGHT - inset * 2);
  ctx.stroke();
}

/** A square spiral ("key fret") in one corner. gx and gy are 1 or -1: which way the corner faces. */
function fretCorner(ctx: CanvasRenderingContext2D, cx: number, cy: number, gx: number, gy: number, u: number) {
  const pts: Array<[number, number]> = [[0, 8], [0, 0], [8, 0], [8, 8], [2, 8], [2, 2], [6, 2], [6, 6], [4, 6], [4, 4]];
  ctx.beginPath();
  pts.forEach(([x, y], i) => {
    const px = cx + gx * x * u;
    const py = cy + gy * y * u;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.stroke();
}

/**
 * The lattice corner: a staircase of small square windows that steps down from the corner, in one line
 * weight, ending in a hooked end along each frame line. It is drawn the same along both edges (the shape
 * is mirrored on its own diagonal), so all four corners come out identical. The proportions were
 * measured off the printed reference, in its own pixels: one cell is about 138 across, K turns that into
 * card units.
 */
const LATTICE_K = 0.159;
/** How far the corner ornament reaches along the frame, in card units: the straight frame starts here. */
const LATTICE_REACH = 88;
// Cell edges across and down (the last cell of each run is narrower, as in the reference).
const LC = [0, 138, 276, 414, 520];
// The square windows, as [column, row].
const LATTICE_CELLS: Array<[number, number]> = [
  [0, 0], [2, 0],
  [1, 1], [2, 1], [3, 1],
  [0, 2], [1, 2], [2, 2],
  [1, 3],
];
// Extra lines, written for the top edge as [x1, y1, x2, y2]; each is repeated mirrored on the diagonal.
const LATTICE_EXTRA: Array<[number, number, number, number]> = [
  [0, 138, 610, 138], // the long line under the first row of windows, running out to the hook
  [555, 0, 555, 138], // the hook's upright, where the frame line starts
  [605, 65, 605, 138], // the small step inside the hook
  [605, 65, 695, 65],
];

function latticeCorner(ctx: CanvasRenderingContext2D, cx: number, cy: number, gx: number, gy: number) {
  const px = (x: number) => cx + gx * x * LATTICE_K;
  const py = (y: number) => cy + gy * y * LATTICE_K;
  ctx.beginPath();
  for (const [c, r] of LATTICE_CELLS) {
    for (const [u, v] of [[c, r], [r, c]]) {
      // Both the window and its mirror on the diagonal.
      ctx.moveTo(px(LC[u]), py(LC[v]));
      ctx.lineTo(px(LC[u + 1]), py(LC[v]));
      ctx.lineTo(px(LC[u + 1]), py(LC[v + 1]));
      ctx.lineTo(px(LC[u]), py(LC[v + 1]));
      ctx.closePath();
    }
  }
  for (const [x1, y1, x2, y2] of LATTICE_EXTRA) {
    ctx.moveTo(px(x1), py(y1));
    ctx.lineTo(px(x2), py(y2));
    ctx.moveTo(px(y1), py(x1));
    ctx.lineTo(px(y2), py(x2));
  }
  ctx.stroke();
}

function drawBorder(ctx: CanvasRenderingContext2D, kind: QrCardBorder, color: string, tint: string) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineJoin = "round";
  ctx.lineCap = "butt";
  switch (kind) {
    case "solid":
      strokeRect(ctx, 36, 53, 6);
      break;
    case "double":
      strokeRect(ctx, 35, 54, 4);
      strokeRect(ctx, 51, 38, 2.5);
      break;
    case "thick-thin":
      strokeRect(ctx, 38, 52, 9);
      strokeRect(ctx, 55, 36, 2.5);
      break;
    case "square":
      ctx.lineJoin = "miter";
      strokeRect(ctx, 36, 0, 6);
      break;
    case "square-double":
      ctx.lineJoin = "miter";
      strokeRect(ctx, 35, 0, 4.5);
      strokeRect(ctx, 53, 0, 2.5);
      break;
    case "corners": {
      const r = 53;
      const arm = 190;
      ctx.lineWidth = lw(8);
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(X0, Y0 + arm);
      ctx.lineTo(X0, Y0 + r);
      ctx.arcTo(X0, Y0, X0 + r, Y0, r);
      ctx.lineTo(X0 + arm, Y0);
      ctx.moveTo(X1 - arm, Y0);
      ctx.lineTo(X1 - r, Y0);
      ctx.arcTo(X1, Y0, X1, Y0 + r, r);
      ctx.lineTo(X1, Y0 + arm);
      ctx.moveTo(X1, Y1 - arm);
      ctx.lineTo(X1, Y1 - r);
      ctx.arcTo(X1, Y1, X1 - r, Y1, r);
      ctx.lineTo(X1 - arm, Y1);
      ctx.moveTo(X0 + arm, Y1);
      ctx.lineTo(X0 + r, Y1);
      ctx.arcTo(X0, Y1, X0, Y1 - r, r);
      ctx.lineTo(X0, Y1 - arm);
      ctx.stroke();
      break;
    }
    case "square-corners": {
      const arm = 150;
      ctx.lineJoin = "miter";
      ctx.lineWidth = lw(6);
      ctx.beginPath();
      ctx.moveTo(X0, Y0 + arm);
      ctx.lineTo(X0, Y0);
      ctx.lineTo(X0 + arm, Y0);
      ctx.moveTo(X1 - arm, Y0);
      ctx.lineTo(X1, Y0);
      ctx.lineTo(X1, Y0 + arm);
      ctx.moveTo(X1, Y1 - arm);
      ctx.lineTo(X1, Y1);
      ctx.lineTo(X1 - arm, Y1);
      ctx.moveTo(X0 + arm, Y1);
      ctx.lineTo(X0, Y1);
      ctx.lineTo(X0, Y1 - arm);
      ctx.stroke();
      break;
    }
    case "fret": {
      // A thin square frame that runs into a square-spiral key fret in each corner.
      const u = 11;
      ctx.lineJoin = "miter";
      ctx.lineWidth = lw(4);
      ctx.beginPath();
      ctx.moveTo(X0 + 8 * u, Y0);
      ctx.lineTo(X1 - 8 * u, Y0);
      ctx.moveTo(X0 + 8 * u, Y1);
      ctx.lineTo(X1 - 8 * u, Y1);
      ctx.moveTo(X0, Y0 + 8 * u);
      ctx.lineTo(X0, Y1 - 8 * u);
      ctx.moveTo(X1, Y0 + 8 * u);
      ctx.lineTo(X1, Y1 - 8 * u);
      ctx.stroke();
      fretCorner(ctx, X0, Y0, 1, 1, u);
      fretCorner(ctx, X1, Y0, -1, 1, u);
      fretCorner(ctx, X0, Y1, 1, -1, u);
      fretCorner(ctx, X1, Y1, -1, -1, u);
      break;
    }
    case "lattice": {
      // A frame in one line weight that runs into a staircase lattice in each corner.
      const reach = LATTICE_REACH;
      ctx.lineJoin = "miter";
      ctx.lineCap = "square";
      ctx.lineWidth = 5.6 * Math.min(BOOST, 1.6);
      ctx.beginPath();
      ctx.moveTo(X0 + reach, Y0);
      ctx.lineTo(X1 - reach, Y0);
      ctx.moveTo(X0 + reach, Y1);
      ctx.lineTo(X1 - reach, Y1);
      ctx.moveTo(X0, Y0 + reach);
      ctx.lineTo(X0, Y1 - reach);
      ctx.moveTo(X1, Y0 + reach);
      ctx.lineTo(X1, Y1 - reach);
      ctx.stroke();
      latticeCorner(ctx, X0, Y0, 1, 1);
      latticeCorner(ctx, X1, Y0, -1, 1);
      latticeCorner(ctx, X0, Y1, 1, -1);
      latticeCorner(ctx, X1, Y1, -1, -1);
      break;
    }
    case "studs": {
      ctx.lineJoin = "miter";
      strokeRect(ctx, 40, 0, 3.5);
      const size = lw(26);
      for (const [x, y] of [[40, 40], [WIDTH - 40, 40], [40, HEIGHT - 40], [WIDTH - 40, HEIGHT - 40]]) {
        ctx.fillRect(x - size / 2, y - size / 2, size, size);
      }
      break;
    }
    case "notched": {
      // Like a ticket: a quarter circle bitten out of each corner.
      const r = 58;
      ctx.lineWidth = lw(6);
      ctx.beginPath();
      ctx.moveTo(X0 + r, Y0);
      ctx.lineTo(X1 - r, Y0);
      ctx.arc(X1, Y0, r, Math.PI, Math.PI / 2, true);
      ctx.lineTo(X1, Y1 - r);
      ctx.arc(X1, Y1, r, -Math.PI / 2, -Math.PI, true);
      ctx.lineTo(X0 + r, Y1);
      ctx.arc(X0, Y1, r, 0, -Math.PI / 2, true);
      ctx.lineTo(X0, Y0 + r);
      ctx.arc(X0, Y0, r, Math.PI / 2, 0, true);
      ctx.closePath();
      ctx.stroke();
      break;
    }
    case "none":
      // No frame at all: the card is only its background.
      break;
    default:
      // The decorative borders live in their own file.
      drawArtBorder(ctx, kind, color, tint, { x0: X0, y0: Y0, x1: X1, y1: Y1, boost: BOOST });
      break;
  }
  ctx.restore();
}

/** A small picture of a border style for the editor's picker: just the frame on the card colour. */
export function renderBorderSample(kind: QrCardBorder, accent: string, background: string, width = 72): string {
  const scale = width / WIDTH;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(WIDTH * scale);
  canvas.height = Math.round(HEIGHT * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  ctx.scale(scale, scale);
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  BOOST = 2.2;
  try {
    drawBorder(ctx, kind, accent, mix(accent, background, 0.5));
  } finally {
    BOOST = 1;
  }
  return canvas.toDataURL("image/png");
}

export async function generateQRCodeTemplate(
  data: QRTemplateData,
  options: QRTemplateOptions = {},
): Promise<string> {
  const scale = options.scale ?? DEFAULT_SCALE;
  const style = sanitizeQrCardStyle(data.style ?? DEFAULT_QR_CARD_STYLE);
  const palette = derivePalette(style);
  const fonts = resolveFontSet(style);

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Failed to get canvas context");
  canvas.width = Math.round(WIDTH * scale);
  canvas.height = Math.round(HEIGHT * scale);
  ctx.scale(scale, scale);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  await loadFontSet(fonts);

  const steps = stepIcons({ line: palette.iconLine, wash: palette.wash, screen: palette.screen });
  const [qr, logo, plate, ...stepImages] = await Promise.all([
    loadImage(data.qrCodeDataUrl),
    data.logoUrl ? loadLogo(data.logoUrl) : Promise.resolve(null),
    loadImage(TZS_PLATE_SRC),
    ...steps.map((s) => loadImage(svgDataUrl(s.svg))),
  ]);
  if (!qr) throw new Error("Failed to load QR code image");

  // --- Page and frame ---
  ctx.fillStyle = palette.background;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  drawBorder(ctx, style.border, palette.accent, mix(palette.accent, palette.background, 0.5));

  // --- Restaurant name: one big line; a long name drops to two smaller lines ---
  const rawName = data.restaurantName || "Restaurant";
  const nameText = style.nameCase === "title" ? toTitleCase(rawName) : rawName.toUpperCase();
  const spacingEm = fonts.nameSpacingEm;
  const nameMax = ORNATE_BORDERS.includes(style.border) ? 710 : 860;
  let name = fitFont(ctx, nameText, fonts.name, 96, 56, nameMax, 1, spacingEm);
  let nameBaselines = [165];
  if (!name.fits) {
    name = fitFont(ctx, nameText, fonts.name, 64, 34, nameMax, 2, spacingEm);
    nameBaselines = [62 + name.size * 0.95, 62 + name.size * 2.0];
    if (!name.fits) {
      // Still too long at the smallest size: end the second line with an ellipsis rather than drop words silently.
      ctx.font = fontOf(fonts.name, name.size);
      setSpacing(ctx, spacingEm * name.size);
      const all = wrap(ctx, nameText, nameMax);
      let rest = all.slice(1).join(" ");
      while (rest.length > 1 && ctx.measureText(`${rest}…`).width > nameMax) rest = rest.slice(0, -1).trimEnd();
      setSpacing(ctx, 0);
      name = { ...name, lines: [all[0] ?? nameText, `${rest}…`] };
    }
  }
  name.lines.forEach((line, i) =>
    centred(ctx, line, CX, nameBaselines[i] ?? nameBaselines[0], fontOf(fonts.name, name.size), palette.ink, spacingEm * name.size),
  );

  // --- TABLE between two thin lines, then the number ---
  ctx.font = fontOf(fonts.label, 34);
  setSpacing(ctx, 13.6);
  const labelW = ctx.measureText("TABLE").width - 13.6;
  setSpacing(ctx, 0);
  ctx.fillStyle = palette.accent;
  ctx.fillRect(CX - labelW / 2 - 26 - 140, 226, 140, 2.5);
  ctx.fillRect(CX + labelW / 2 + 26, 226, 139, 2.5);
  centred(ctx, "TABLE", CX, 238.5, fontOf(fonts.label, 34), palette.ink, 13.6);
  const tableText = data.tableNumber.replace(/^table\s*/i, "");
  const table = fitFont(ctx, tableText, fonts.tableNumber, 112, 48, 600, 1);
  centred(ctx, table.lines[0] ?? tableText, CX, 346, fontOf(fonts.tableNumber, table.size), palette.accent);

  // --- QR code on a white card with a soft glow in the accent colour ---
  // The code fills the white card but for the design's padding (the card is 493 x 493.6 around a code
  // about 410 wide). The card and the code stay white and black whatever the style: they must scan.
  const CARD_W = 493;
  const CARD_H = 493.6;
  const QR = 410;
  const qrX = CX - QR / 2;
  const qrY = 394 + (CARD_H - QR) / 2;
  const [ar, ag, ab] = hexToRgb(palette.accent);
  ctx.save();
  ctx.shadowColor = `rgba(${ar}, ${ag}, ${ab}, 0.30)`;
  ctx.shadowBlur = 28 * scale;
  ctx.shadowOffsetY = 6 * scale;
  ctx.fillStyle = "#FFFFFF";
  ctx.beginPath();
  ctx.roundRect(CX - CARD_W / 2, 394, CARD_W, CARD_H, 42);
  ctx.fill();
  ctx.restore();
  const bounds = codeBounds(qr);
  ctx.imageSmoothingEnabled = false; // keep the squares sharp
  ctx.drawImage(qr, bounds.x, bounds.y, bounds.size, bounds.size, qrX, qrY, QR, QR);
  ctx.imageSmoothingEnabled = true;

  // The restaurant's logo in the middle, when it has one, in a round badge (120 across, as in the design)
  // that sets it apart from the code: the code is made with high error correction, so it still scans with
  // its middle covered. The logo is cropped to a circle inside a white ring, whatever shape the file is
  // (a wide or square logo would otherwise show as a rectangle with corners poking out of the badge).
  if (logo) {
    const r = 60;
    const ring = 6;
    const qy = qrY + QR / 2;
    ctx.fillStyle = "#FFFFFF";
    ctx.beginPath();
    ctx.arc(CX, qy, r, 0, Math.PI * 2);
    ctx.fill();
    const inner = r - ring;
    // The whole logo is shown (a wide name must not be cut off), centred, and the circle is filled with the
    // logo's own background colour so no white bands show above and below it. Anything outside the circle
    // (the corners of a wide or square file) is clipped away.
    const k = Math.min((inner * 2 * 0.96) / logo.naturalWidth, (inner * 2 * 0.96) / logo.naturalHeight);
    const w = logo.naturalWidth * k;
    const h = logo.naturalHeight * k;
    ctx.save();
    ctx.beginPath();
    ctx.arc(CX, qy, inner, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = edgeColour(logo);
    ctx.fillRect(CX - inner, qy - inner, inner * 2, inner * 2);
    ctx.drawImage(logo, CX - w / 2, qy - h / 2, w, h);
    ctx.restore();
  }

  // --- How to use: heading, then three steps in 233 wide columns 40 apart ---
  centred(ctx, "HOW TO USE", CX, 979, fontOf(fonts.label, 30), palette.ink, 3.6);
  steps.forEach((step, i) => {
    const colCx = 138 + i * 273 + 116.5;
    const img = stepImages[i];
    if (img) ctx.drawImage(img, colCx - 60, 1017, 120, 120);

    // numbered badge (38 across) and label, 12 apart, centred as a pair on the column
    ctx.font = fontOf(fonts.body, 26);
    const textW = ctx.measureText(step.label).width;
    const rowX = colCx - (38 + 12 + textW) / 2;
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.arc(rowX + 19, 1161, 19, 0, Math.PI * 2);
    ctx.fill();
    centred(ctx, String(i + 1), rowX + 19, 1168.5, fontOf(fonts.label, 21), palette.badgeText);
    ctx.font = fontOf(fonts.body, 26);
    ctx.fillStyle = palette.ink;
    ctx.textAlign = "left";
    ctx.fillText(step.label, rowX + 38 + 12, 1170.5);
    ctx.textAlign = "center";
  });
  centred(ctx, "Unable to scan? Ask our staff for help.", CX, 1235, fontOf(fonts.note, 26), palette.muted);

  // --- Footer: two rules, then the Toh Zawa Sho lockup, Powered by, and the website ---
  ctx.fillStyle = palette.accent;
  ctx.fillRect(238, 1370, 98, 2);
  ctx.fillRect(719, 1370, 97, 2);

  ctx.font = fontOf(BRAND_FACE, 35);
  const brandText = "TOH ZAWA SHO";
  const brandW = ctx.measureText(brandText).width;
  const lockupX = CX - (39 + 15 + brandW) / 2;
  if (plate) {
    // The mark is a square picture; the design shows a 39 x 38 window onto it, scaled up and shifted.
    ctx.save();
    ctx.beginPath();
    ctx.rect(lockupX, 1305, 39, 38);
    ctx.clip();
    ctx.drawImage(plate, lockupX - 1.1183 * 39, 1305 - 0.336 * 38, 3.2883 * 39, 3.2969 * 38);
    ctx.restore();
  }
  ctx.fillStyle = BRAND_COPPER;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(brandText, lockupX + 39 + 15, 1336);
  ctx.textAlign = "center";

  centred(ctx, "Powered by NabaTech", CX, 1380, fontOf(fonts.body, 24), palette.ink);
  centred(ctx, "www.tohzawasho.com", CX, 1422, fontOf(fonts.body, 24), palette.ink);

  return canvas.toDataURL("image/png");
}
