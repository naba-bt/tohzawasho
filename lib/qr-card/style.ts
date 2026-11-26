// lib/qr-card/style.ts
// What an owner may change on the printed QR card, and the maths that keeps every choice readable.
//
// The owner picks three colours (background, accent, text), a font set, a border and the name's case.
// Everything else (what is on the card, in which order, the QR code, the Toh Zawa Sho footer) is fixed.
// Other colours on the card (the icon tint, the badges, the soft glow) are worked out from these three,
// so a card can never end up with a dozen unrelated colours.
//
// Used by the server (to check what is saved) and by the browser (the editor and the card drawing).

// Free Google fonts an owner can choose from. null in the style means the font the card was designed with.
export const QR_CARD_FONT_IDS = [
  "inter",
  "poppins",
  "montserrat",
  "roboto",
  "lato",
  "open-sans",
  "dm-sans",
  "raleway",
  "work-sans",
  "source-sans",
  "nunito",
  "quicksand",
  "playfair-display",
  "lora",
  "merriweather",
  "cormorant-garamond",
  "oswald",
  "bebas-neue",
  "abril-fatface",
] as const;
export type QrCardFontId = (typeof QR_CARD_FONT_IDS)[number];

export type QrCardFontCategory = "sans" | "rounded" | "serif" | "display";

export const QR_CARD_FONT_INFO: Record<QrCardFontId, { label: string; category: QrCardFontCategory }> = {
  inter: { label: "Inter", category: "sans" },
  poppins: { label: "Poppins", category: "sans" },
  montserrat: { label: "Montserrat", category: "sans" },
  roboto: { label: "Roboto", category: "sans" },
  lato: { label: "Lato", category: "sans" },
  "open-sans": { label: "Open Sans", category: "sans" },
  "dm-sans": { label: "DM Sans", category: "sans" },
  raleway: { label: "Raleway", category: "sans" },
  "work-sans": { label: "Work Sans", category: "sans" },
  "source-sans": { label: "Source Sans 3", category: "sans" },
  nunito: { label: "Nunito", category: "rounded" },
  quicksand: { label: "Quicksand", category: "rounded" },
  "playfair-display": { label: "Playfair Display", category: "serif" },
  lora: { label: "Lora", category: "serif" },
  merriweather: { label: "Merriweather", category: "serif" },
  "cormorant-garamond": { label: "Cormorant Garamond", category: "serif" },
  oswald: { label: "Oswald", category: "display" },
  "bebas-neue": { label: "Bebas Neue", category: "display" },
  "abril-fatface": { label: "Abril Fatface", category: "display" },
};

export const QR_CARD_FONT_CATEGORY_LABELS: Record<QrCardFontCategory, string> = {
  sans: "Sans serif",
  rounded: "Rounded",
  serif: "Serif",
  display: "Display (for titles)",
};

/** Fonts that stay easy to read at small sizes: the only ones offered for the card's smaller text. */
export const QR_CARD_TEXT_FONT_IDS: readonly QrCardFontId[] = QR_CARD_FONT_IDS.filter(
  (id) => QR_CARD_FONT_INFO[id].category !== "display",
);

export const QR_CARD_BORDERS = [
  "none",
  "solid",
  "double",
  "thick-thin",
  "square",
  "square-double",
  "corners",
  "square-corners",
  "fret",
  "lattice",
  "studs",
  "notched",
  "knots",
  "key-frame",
  "key-double",
  "two-line-key",
  "lattice-brackets",
  "taper",
  "deco",
  "flourish",
  "ornate",
  "ribbon",
  "vine",
  "sprig",
  "sparkle",
] as const;
export type QrCardBorder = (typeof QR_CARD_BORDERS)[number];

export const QR_CARD_NAME_CASES = ["upper", "title"] as const;
export type QrCardNameCase = (typeof QR_CARD_NAME_CASES)[number];

export interface QrCardStyle {
  /** Page colour, #RRGGBB. */
  background: string;
  /** Frame, TABLE lines, table number, step badges, icon tint, glow, footer rules, #RRGGBB. */
  accent: string;
  /** Text colour, #RRGGBB; null means black or white, whichever reads better on the background. */
  text: string | null;
  /** Font of the restaurant name, TABLE, the table number and HOW TO USE; null is the designed one. */
  titleFont: QrCardFontId | null;
  /** Font of the step labels, the help line and the footer lines; null is the designed one. */
  textFont: QrCardFontId | null;
  border: QrCardBorder;
  nameCase: QrCardNameCase;
}

export const DEFAULT_QR_CARD_STYLE: QrCardStyle = {
  background: "#FFFFFF",
  accent: "#C97F4F",
  text: null,
  titleFont: null,
  textFont: null,
  border: "solid",
  nameCase: "upper",
};

export const QR_CARD_BORDER_LABELS: Record<QrCardBorder, string> = {
  none: "No border",
  solid: "Solid",
  double: "Double",
  "thick-thin": "Thick and thin",
  square: "Square",
  "square-double": "Square double",
  corners: "Round corner brackets",
  "square-corners": "Square corner brackets",
  fret: "Key-fret corners",
  lattice: "Lattice corners",
  studs: "Corner studs",
  notched: "Ticket notches",
  knots: "Knot squares",
  "key-frame": "Key frame",
  "key-double": "Double key frame",
  "two-line-key": "Two-line key",
  "lattice-brackets": "Lattice brackets",
  taper: "Tapered knot corners",
  deco: "Deco corners",
  flourish: "Flourish corners",
  ornate: "Ornate scroll",
  ribbon: "Ribbon flourish",
  vine: "Leaf vine",
  sprig: "Leaf sprigs",
  sparkle: "Sparkles",
};

/** Borders with big corner ornaments: the restaurant name keeps a little further from the edges. */
export const ORNATE_BORDERS: readonly QrCardBorder[] = [
  "fret",
  "lattice",
  "knots",
  "key-frame",
  "key-double",
  "two-line-key",
  "lattice-brackets",
  "taper",
  "deco",
  "flourish",
  "ornate",
  "vine",
  "sprig",
];

/** Ready-made colour pairs, so most owners never open a colour picker. */
export const QR_CARD_THEMES: ReadonlyArray<{ name: string; background: string; accent: string }> = [
  { name: "Copper", background: "#FFFFFF", accent: "#C97F4F" },
  { name: "Forest", background: "#FFFFFF", accent: "#2F7D5B" },
  { name: "Ocean", background: "#FFFFFF", accent: "#2F6FA8" },
  { name: "Plum", background: "#FFFFFF", accent: "#8A4B8F" },
  { name: "Ruby", background: "#FFF8F6", accent: "#B83A3A" },
  { name: "Charcoal", background: "#1F1D1B", accent: "#E0B070" },
];

// ---------------------------------------------------------------------------
// Colour maths
// ---------------------------------------------------------------------------

const HEX = /^#[0-9a-fA-F]{6}$/;

export function isHex(value: unknown): value is string {
  return typeof value === "string" && HEX.test(value);
}

/** "#abc", "abc" or "#AABBCC" as "#AABBCC"; null when it is not a colour. */
export function normalizeHex(input: string): string | null {
  let v = input.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(v)) v = v.split("").map((c) => c + c).join("");
  return /^[0-9a-fA-F]{6}$/.test(v) ? `#${v.toUpperCase()}` : null;
}

export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const c = (x: number) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`.toUpperCase();
}

/** `amount` of `b` mixed into `a` (0 is all a, 1 is all b). */
export function mix(a: string, b: string, amount: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  return rgbToHex(ar + (br - ar) * amount, ag + (bg - ag) * amount, ab + (bb - ab) * amount);
}

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const NEAR_BLACK = "#0F0F0F";
const WHITE = "#FFFFFF";

/** Black or white, whichever is easier to read on `bg`. */
export function readableOn(bg: string): string {
  return contrast(bg, NEAR_BLACK) >= contrast(bg, WHITE) ? NEAR_BLACK : WHITE;
}

/** `colour` nudged toward black or white (whichever helps) until it reaches `ratio` against `against`. */
export function ensureContrast(colour: string, against: string, ratio: number): string {
  if (contrast(colour, against) >= ratio) return colour;
  const target = luminance(against) > 0.4 ? "#000000" : WHITE;
  for (let t = 0.1; t <= 1.0001; t += 0.1) {
    const next = mix(colour, target, t);
    if (contrast(next, against) >= ratio) return next;
  }
  return target;
}

// ---------------------------------------------------------------------------
// What the card actually draws with
// ---------------------------------------------------------------------------

export interface QrCardPalette {
  background: string;
  accent: string;
  /** Main text. */
  ink: string;
  /** Quiet text (the "Unable to scan" line), the main text at 60 percent over the background. */
  muted: string;
  /** The round wash behind each step icon: the accent, lighter, over the background. */
  wash: string;
  /** Lines of the step icons: the accent, adjusted so it reads on the wash. */
  iconLine: string;
  /** The phone's screen in the step icons. */
  screen: string;
  /** The number inside a step badge. */
  badgeText: string;
}

/** White on a mid or dark accent, as designed; dark only when the accent is so light that white would vanish. */
function badgeTextOn(accent: string): string {
  return contrast(accent, WHITE) >= 2.2 ? WHITE : NEAR_BLACK;
}

export function derivePalette(style: QrCardStyle): QrCardPalette {
  const background = style.background;
  const accent = style.accent;
  const ink = style.text ?? readableOn(background);
  const wash = mix(background, accent, 0.16);
  return {
    background,
    accent,
    ink,
    muted: mix(background, ink, 0.6),
    wash,
    iconLine: ensureContrast(accent, wash, 3),
    screen: luminance(background) > 0.5 ? "#FFFFFF" : background,
    badgeText: badgeTextOn(accent),
  };
}

/** Plain-words problems with a choice, for the editor to show. Empty when it is fine. */
export function styleWarnings(style: QrCardStyle): string[] {
  const out: string[] = [];
  const p = derivePalette(style);
  if (contrast(p.ink, p.background) < 4.5) out.push("The text is hard to read on this background. Try a darker or lighter text colour.");
  if (contrast(p.accent, p.background) < 3) out.push("The accent colour is faint on this background, so the frame and table number may be hard to see.");
  return out;
}

// ---------------------------------------------------------------------------
// Checking what is saved
// ---------------------------------------------------------------------------

function pickOrNull<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

/**
 * Anything (a saved value, a request body) as a safe style. Each field is checked on its own: a field
 * that is missing or not valid falls back to the default, so a half-good value still gives a card.
 */
export function sanitizeQrCardStyle(input: unknown): QrCardStyle {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const colour = (v: unknown, fallback: string) => (typeof v === "string" ? normalizeHex(v) : null) ?? fallback;
  return {
    background: colour(raw.background, DEFAULT_QR_CARD_STYLE.background),
    accent: colour(raw.accent, DEFAULT_QR_CARD_STYLE.accent),
    text: raw.text === null || raw.text === undefined ? null : (typeof raw.text === "string" ? normalizeHex(raw.text) : null),
    titleFont: pickOrNull(raw.titleFont, QR_CARD_FONT_IDS),
    textFont: pickOrNull(raw.textFont, QR_CARD_TEXT_FONT_IDS),
    border: pick(raw.border, QR_CARD_BORDERS, DEFAULT_QR_CARD_STYLE.border),
    nameCase: pick(raw.nameCase, QR_CARD_NAME_CASES, DEFAULT_QR_CARD_STYLE.nameCase),
  };
}

export function isDefaultStyle(style: QrCardStyle): boolean {
  const d = DEFAULT_QR_CARD_STYLE;
  return (
    style.background === d.background &&
    style.accent === d.accent &&
    style.text === d.text &&
    style.titleFont === d.titleFont &&
    style.textFont === d.textFont &&
    style.border === d.border &&
    style.nameCase === d.nameCase
  );
}

/** "the old factory" as "The Old Factory". */
export function toTitleCase(text: string): string {
  return text.toLowerCase().replace(/(^|[\s\-(/])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());
}
