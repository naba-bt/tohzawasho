// lib/qr-card/fonts.ts
// The free Google fonts an owner can put on the printed QR card, and how a style turns into the faces the
// card is drawn with. next/font adds each @font-face to the page when this file is loaded (preload is off,
// so a page only downloads the fonts it actually shows); the canvas that draws the card finds the faces by
// family name.
//
// "Standard" is the font mix the card was designed with: IBM Plex Sans Thai for the name, Montserrat for
// TABLE, the table number and HOW TO USE, Inter for the small text. An owner may replace the title font
// and the text font, each with one family. The Toh Zawa Sho footer always uses Poppins.

import {
  Abril_Fatface,
  Bebas_Neue,
  Cormorant_Garamond,
  DM_Sans,
  IBM_Plex_Sans_Thai,
  Inter,
  Lato,
  Lora,
  Merriweather,
  Montserrat,
  Nunito,
  Open_Sans,
  Oswald,
  Playfair_Display,
  Poppins,
  Quicksand,
  Raleway,
  Roboto,
  Source_Sans_3,
  Work_Sans,
} from "next/font/google";
import type { QrCardFontId, QrCardStyle } from "./style";

// next/font needs every option written out as a plain literal (no shared objects, no spreads).
// preload is off: a page then downloads only the fonts it really shows.
const plex = IBM_Plex_Sans_Thai({ subsets: ["latin"], display: "swap", preload: false, weight: ["700"] });
const inter = Inter({ subsets: ["latin"], display: "swap", preload: false, style: ["normal", "italic"] });
const poppins = Poppins({
  subsets: ["latin"],
  display: "swap",
  preload: false,
  style: ["normal", "italic"],
  weight: ["400", "500", "600", "700", "800"],
});
const montserrat = Montserrat({ subsets: ["latin"], display: "swap", preload: false, style: ["normal", "italic"] });
const roboto = Roboto({ subsets: ["latin"], display: "swap", preload: false, style: ["normal", "italic"] });
const lato = Lato({
  subsets: ["latin"],
  display: "swap",
  preload: false,
  style: ["normal", "italic"],
  weight: ["400", "700", "900"],
});
const openSans = Open_Sans({ subsets: ["latin"], display: "swap", preload: false, style: ["normal", "italic"] });
const dmSans = DM_Sans({ subsets: ["latin"], display: "swap", preload: false, style: ["normal", "italic"] });
const raleway = Raleway({ subsets: ["latin"], display: "swap", preload: false, style: ["normal", "italic"] });
const workSans = Work_Sans({ subsets: ["latin"], display: "swap", preload: false, style: ["normal", "italic"] });
const sourceSans = Source_Sans_3({ subsets: ["latin"], display: "swap", preload: false, style: ["normal", "italic"] });
const nunito = Nunito({ subsets: ["latin"], display: "swap", preload: false, style: ["normal", "italic"] });
const quicksand = Quicksand({ subsets: ["latin"], display: "swap", preload: false });
const playfair = Playfair_Display({ subsets: ["latin"], display: "swap", preload: false, style: ["normal", "italic"] });
const lora = Lora({ subsets: ["latin"], display: "swap", preload: false, style: ["normal", "italic"] });
const merriweather = Merriweather({ subsets: ["latin"], display: "swap", preload: false, style: ["normal", "italic"] });
const cormorant = Cormorant_Garamond({
  subsets: ["latin"],
  display: "swap",
  preload: false,
  style: ["normal", "italic"],
  weight: ["400", "500", "600", "700"],
});
const oswald = Oswald({ subsets: ["latin"], display: "swap", preload: false });
const bebas = Bebas_Neue({ subsets: ["latin"], display: "swap", preload: false, weight: "400" });
const abril = Abril_Fatface({ subsets: ["latin"], display: "swap", preload: false, weight: "400" });

interface CatalogFont {
  family: string;
  /** The weights that exist, or "variable" when any weight from 100 to 900 can be drawn. */
  weights: number[] | "variable";
  /** Whether a true italic is loaded (without one the canvas slants the letters itself). */
  italic: boolean;
  /** Letter spacing of the restaurant name, in em. */
  nameSpacingEm: number;
}

const CATALOG: Record<QrCardFontId, CatalogFont> = {
  inter: { family: inter.style.fontFamily, weights: "variable", italic: true, nameSpacingEm: -0.01 },
  poppins: { family: poppins.style.fontFamily, weights: [400, 500, 600, 700, 800], italic: true, nameSpacingEm: -0.01 },
  montserrat: { family: montserrat.style.fontFamily, weights: "variable", italic: true, nameSpacingEm: -0.01 },
  roboto: { family: roboto.style.fontFamily, weights: "variable", italic: true, nameSpacingEm: 0 },
  lato: { family: lato.style.fontFamily, weights: [400, 700, 900], italic: true, nameSpacingEm: 0 },
  "open-sans": { family: openSans.style.fontFamily, weights: "variable", italic: true, nameSpacingEm: 0 },
  "dm-sans": { family: dmSans.style.fontFamily, weights: "variable", italic: true, nameSpacingEm: -0.01 },
  raleway: { family: raleway.style.fontFamily, weights: "variable", italic: true, nameSpacingEm: 0 },
  "work-sans": { family: workSans.style.fontFamily, weights: "variable", italic: true, nameSpacingEm: -0.01 },
  "source-sans": { family: sourceSans.style.fontFamily, weights: "variable", italic: true, nameSpacingEm: 0 },
  nunito: { family: nunito.style.fontFamily, weights: "variable", italic: true, nameSpacingEm: 0 },
  quicksand: { family: quicksand.style.fontFamily, weights: "variable", italic: false, nameSpacingEm: 0 },
  "playfair-display": { family: playfair.style.fontFamily, weights: "variable", italic: true, nameSpacingEm: 0 },
  lora: { family: lora.style.fontFamily, weights: "variable", italic: true, nameSpacingEm: 0 },
  merriweather: { family: merriweather.style.fontFamily, weights: "variable", italic: true, nameSpacingEm: 0 },
  "cormorant-garamond": { family: cormorant.style.fontFamily, weights: [400, 500, 600, 700], italic: true, nameSpacingEm: 0 },
  oswald: { family: oswald.style.fontFamily, weights: "variable", italic: false, nameSpacingEm: 0.02 },
  "bebas-neue": { family: bebas.style.fontFamily, weights: [400], italic: false, nameSpacingEm: 0.03 },
  "abril-fatface": { family: abril.style.fontFamily, weights: [400], italic: false, nameSpacingEm: 0 },
};

/** The weight a font really has that is closest to the one wanted. */
function pickWeight(font: CatalogFont, wanted: number): number {
  if (font.weights === "variable") return wanted;
  return font.weights.reduce((best, w) => (Math.abs(w - wanted) < Math.abs(best - wanted) ? w : best));
}

/** The family name to show a font's sample in the editor. */
export function sampleFamily(id: QrCardFontId): string {
  return CATALOG[id].family;
}

export interface Face {
  family: string;
  weight: number;
  italic?: boolean;
}

export interface FontSet {
  /** The restaurant's name. */
  name: Face;
  /** The table number. */
  tableNumber: Face;
  /** "TABLE", "HOW TO USE" and the step numbers. */
  label: Face;
  /** Step labels, "Powered by", the website. */
  body: Face;
  /** "Unable to scan?" */
  note: Face;
  /** Letter spacing of the name, in em. */
  nameSpacingEm: number;
}

/** The brand footer's font: fixed. */
export const BRAND_FACE: Face = { family: poppins.style.fontFamily, weight: 700 };

/** The fonts the card was designed with. */
const STANDARD: FontSet = {
  name: { family: plex.style.fontFamily, weight: 700 },
  tableNumber: { family: montserrat.style.fontFamily, weight: 800 },
  label: { family: montserrat.style.fontFamily, weight: 700 },
  body: { family: inter.style.fontFamily, weight: 500 },
  note: { family: montserrat.style.fontFamily, weight: 500, italic: true },
  nameSpacingEm: -0.02,
};

/** The faces for a style: the owner's title font and text font, or the standard ones where none is chosen. */
export function resolveFontSet(style: Pick<QrCardStyle, "titleFont" | "textFont">): FontSet {
  const set: FontSet = { ...STANDARD };
  if (style.titleFont) {
    const f = CATALOG[style.titleFont];
    set.name = { family: f.family, weight: pickWeight(f, 700) };
    set.tableNumber = { family: f.family, weight: pickWeight(f, 800) };
    set.label = { family: f.family, weight: pickWeight(f, 700) };
    set.nameSpacingEm = f.nameSpacingEm;
  }
  if (style.textFont) {
    const f = CATALOG[style.textFont];
    set.body = { family: f.family, weight: pickWeight(f, 500) };
    set.note = { family: f.family, weight: pickWeight(f, 500), italic: true };
  }
  return set;
}

/** A canvas / CSS font shorthand for a face at a size. */
export function fontOf(face: Face, size: number): string {
  return `${face.italic ? "italic " : ""}${face.weight} ${size}px ${face.family}`;
}

/** Wait until every face of a set (and the footer's) can be drawn. */
export async function loadFontSet(set: FontSet): Promise<void> {
  const faces = [set.name, set.tableNumber, set.label, set.body, set.note, BRAND_FACE];
  await Promise.all(faces.map((f) => document.fonts.load(fontOf(f, 24)).catch(() => [])));
}
