// lib/utils/qr-card-art.ts
// Small line drawings of the three scan steps (open the camera, scan the code, tap the link), all in
// one brown line on a light beige circle, the same size and stroke. They are plain SVG strings so
// the printed QR card can draw them on its canvas.

export interface StepIconColours {
  /** The drawing's line colour. */
  line: string;
  /** The round wash behind the phone. */
  wash: string;
  /** The phone's screen. */
  screen: string;
}

// A phone standing upright on a soft round wash, with room to spare around it; each step draws on its screen.
function phone(c: StepIconColours, screen: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" fill="none" stroke="${c.line}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="48" cy="48" r="44" fill="${c.wash}" stroke="none"/>
  <rect x="31" y="19" width="34" height="58" rx="6.5" fill="${c.screen}"/>
  <path d="M44 24.5h8"/>
  ${screen}
</svg>`;
}

export function stepIcons(c: StepIconColours): ReadonlyArray<{ label: string; svg: string }> {
  return [
  {
    label: "Open Camera",
    svg: phone(c, `
  <g transform="translate(0 4)">
    <path d="M43 39l2-3h6l2 3h4a2.5 2.5 0 0 1 2.5 2.5v11a2.5 2.5 0 0 1-2.5 2.5H39a2.5 2.5 0 0 1-2.5-2.5v-11A2.5 2.5 0 0 1 39 39z"/>
    <circle cx="48" cy="47" r="4.5"/>
  </g>`),
  },
  {
    label: "Scan QR",
    // The first version of this icon: scan corners around a small QR mark, centred on the shorter phone.
    svg: phone(c, `
  <g transform="translate(0 4.5)">
    <path d="M36 35v-4h4M56 31h4v4M60 55v4h-4M40 59h-4v-4"/>
    <rect x="40.5" y="35.5" width="6" height="6" rx="1"/>
    <rect x="49.5" y="35.5" width="6" height="6" rx="1"/>
    <rect x="40.5" y="48.5" width="6" height="6" rx="1"/>
    <path d="M50 49h2M54 49h1.5M52 52h2M50 55h2M54 55h1.5"/>
  </g>`),
  },
  {
    label: "Tap the Link",
    svg: phone(c, `
  <rect x="36" y="29" width="24" height="9" rx="4.5"/>
  <path d="M41 33.5h9"/>
  <g transform="translate(42 37) scale(1.2)" stroke-width="1.9">
    <path d="M18 11a2 2 0 1 1 4 0v3a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15V4a2 2 0 0 1 4 0v6l3 0v-1a2 2 0 0 1 4 0z" fill="${c.screen}" stroke="none"/>
    <path d="M22 14a8 8 0 0 1-8 8"/>
    <path d="M18 11v-1a2 2 0 0 0-2-2a2 2 0 0 0-2 2"/>
    <path d="M14 10V9a2 2 0 0 0-2-2a2 2 0 0 0-2 2v1"/>
    <path d="M10 9.5V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v10"/>
    <path d="M18 11a2 2 0 1 1 4 0v3a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>
  </g>`),
  },
  ];
}

/** An SVG string as something an <img> or a canvas can load. */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// A square picture of the Toh Zawa Sho mark, exported from the Figma design (public/qr-card); the card
// shows only its middle part (see the generator).
export const TZS_PLATE_SRC = "/qr-card/tzs-plate.png";
