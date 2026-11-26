// lib/utils/qr-card-border-art.ts
// The decorative borders of the printed QR card: key and lattice corners, scroll flourishes, leaf vines,
// sparkles and so on. Each one is drawn as lines and shapes in the owner's accent colour (a few use a lighter
// tint of it for a second line), so any colour works.
//
// The geometric corners are written as lists of lines measured off a reference picture, in that picture's own
// pixels ("crop" units). `k` turns crop units into card units, and `ax, ay` is the point of the picture that
// sits on the frame corner. The same corner is mirrored into all four corners of the card. The names
// FX / FY stand for "as far as the middle of the card", AX / AY for "as far as this design's arm length".

import type { QrCardBorder } from "@/lib/qr-card/style";

export interface BorderBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Line thickening for the editor's small pictures (1 on the real card). */
  boost: number;
}

type Token = "FX" | "FY" | "AX" | "AY";
type Pt = [number | Token, number | Token];

interface Line {
  pts: Pt[];
  /** Thickness in crop units (default: the design's). */
  w?: number;
  closed?: boolean;
  /** The lighter tint instead of the accent. */
  tint?: boolean;
  /** Draw as round dots, this many crop units apart. */
  dots?: number;
}

interface Fill {
  path: string;
  evenodd?: boolean;
  tint?: boolean;
}

interface Corner {
  k: number;
  ax: number;
  ay: number;
  w: number;
  /** Length of the broken arms, in card units, for designs whose frame stops short of the middle. */
  arm?: number;
  lines: Line[];
  fills?: Fill[];
}

const rect = (x1: number, y1: number, x2: number, y2: number, tint = false): Line => ({
  pts: [[x1, y1], [x2, y1], [x2, y2], [x1, y2]],
  closed: true,
  tint,
});

// ---------------------------------------------------------------------------
// Geometric corners
// ---------------------------------------------------------------------------

/** Four squares knotted together, a frame running into them (gold knot frame). */
const KNOTS: Corner = {
  k: 0.14,
  ax: 111,
  ay: 136,
  w: 62,
  lines: [
    rect(111, 105, 358, 351),
    rect(358, 331, 603, 578),
    rect(603, 331, 853, 578),
    rect(358, 578, 603, 823),
    { pts: [["FX", 136], [598, 136], [598, 331]] },
    { pts: [[111, "FY"], [111, 582], [358, 582]] },
  ],
};

/** A double frame whose inner line steps round key squares (gold key frame). */
const KEY_FRAME: Corner = {
  k: 0.19,
  ax: 58,
  ay: 58,
  w: 27,
  lines: [
    { pts: [["FX", 58], [58, 58], [58, "FY"]] },
    { pts: [[283, 58], [283, 283]] },
    { pts: [[58, 283], [283, 283]] },
    {
      pts: [[396, 480], [396, 157], [170, 157], [170, 378], [496, 378], [496, 157], [718, 157], [718, 382], [598, 382], [598, 258], ["FX", 258]],
    },
    { pts: [[396, 480], [170, 480], [170, 703], [405, 703], [405, 583], [283, 583], [283, "FY"]] },
  ],
};

/** Thin lattice brackets with a gap in the middle of each side. */
const LATTICE_BRACKETS: Corner = {
  k: 0.22,
  ax: 70,
  ay: 73,
  w: 22,
  arm: 300,
  lines: [
    rect(70, 73, 183, 187),
    { pts: [[127, 130], [303, 130]] },
    { pts: [[127, 130], [127, 310], [185, 310], [185, 130]] },
    { pts: [[243, 130], [243, 250]] },
    { pts: [[303, 130], [303, 190], [183, 190]] },
    rect(418, 88, 462, 130),
    { pts: [["AX", 88], [515, 88], [515, 130], [462, 130], [462, 165], [370, 165], [370, 73], [240, 73], [240, 250]] },
    { pts: [[75, "AY"], [75, 528], [128, 528], [128, 430], [78, 430], [78, 478], [163, 478], [163, 385], [70, 385], [70, 250], [240, 250]] },
  ],
};

/** A line and a thinner, lighter line that weave through a key square (two-tone key). */
const TWO_LINE_KEY: Corner = {
  k: 0.33,
  ax: 58,
  ay: 45,
  w: 20,
  arm: 250,
  lines: [
    { pts: [["FX", 45], [210, 45], [210, 229], [273, 229], [273, 169], [58, 169], [58, "FY"]] },
    { pts: [["AX", 106], [58, 106]], w: 13, tint: true },
    { pts: [[120, 42], [120, "AY"]], w: 13, tint: true },
    { ...rect(58, 42, 120, 106, true), w: 13 },
  ],
};

/** A thick frame, a thin inner frame, a dotted line, and small squares at each corner (deco corners). */
const DECO: Corner = {
  k: 0.235,
  ax: 75,
  ay: 80,
  w: 20,
  lines: [
    { pts: [[75, "FY"], [75, 80], [390, 80], [390, 195]] },
    { pts: [["FX", 80], [445, 80], [445, 240], [372, 240]] },
    { pts: [[75, 465], [232, 465], [232, 390]] },
    { pts: [[135, 152], [370, 152]], w: 12, tint: true },
    { pts: [[135, 152], [135, 400], [195, 400]], w: 12, tint: true },
    { pts: [[400, 155], ["FX", 155]], w: 13, tint: true, dots: 70 },
    { pts: [[140, 510], [140, "FY"]], w: 13, tint: true, dots: 70 },
    { pts: [["FX", 240], [528, 240], [528, 310], [440, 310], [440, 380], [236, 380]], w: 12 },
    { pts: [[222, "FY"], [222, 545], [300, 545], [300, 468], [372, 468], [376, 250]], w: 12 },
    { ...rect(208, 222, 298, 312), w: 12 },
  ],
};

/** Two thin frames with a stepped key in the corner (navy key frame). */
const KEY_DOUBLE: Corner = {
  k: 0.2,
  ax: 75,
  ay: 80,
  w: 20,
  lines: [
    { pts: [["FX", 80], [75, 80], [75, "FY"]] },
    { pts: [[378, 80], [378, 388], [75, 388]] },
    rect(155, 160, 322, 328),
    rect(272, 285, 322, 330),
    { pts: [[272, 285], [610, 285]] },
    { pts: [[272, 285], [272, 625]] },
    { pts: [["FX", 160], [455, 160], [455, 468], [155, 468], [155, "FY"]] },
  ],
};

// ---------------------------------------------------------------------------
// The tapered knot corner is symmetrical on its diagonal, so it is written once and flipped.
// ---------------------------------------------------------------------------

function flipPt([x, y]: Pt): Pt {
  const swap = (t: number | Token): number | Token => (t === "FX" ? "FY" : t === "FY" ? "FX" : t === "AX" ? "AY" : t === "AY" ? "AX" : t);
  return [swap(y), swap(x)];
}

/** Flip an SVG path (absolute M L H V Q C Z only) on the diagonal. */
function flipPath(d: string): string {
  const tokens = d.match(/[MLHVQCZ]|-?\d*\.?\d+/g) ?? [];
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const cmd = tokens[i++];
    if (cmd === "Z") {
      out.push("Z");
    } else if (cmd === "H") {
      out.push("V", tokens[i++]);
    } else if (cmd === "V") {
      out.push("H", tokens[i++]);
    } else {
      const pairs = cmd === "Q" ? 2 : cmd === "C" ? 3 : 1;
      out.push(cmd);
      for (let p = 0; p < pairs; p++) {
        const x = tokens[i++];
        const y = tokens[i++];
        out.push(`${y} ${x}`);
      }
    }
  }
  return out.join(" ");
}

function symmetrical(half: Corner): Corner {
  return {
    ...half,
    lines: [...half.lines, ...half.lines.map((l) => ({ ...l, pts: l.pts.map(flipPt) }))],
    fills: [...(half.fills ?? []), ...(half.fills ?? []).map((f) => ({ ...f, path: flipPath(f.path) }))],
  };
}

const TAPER: Corner = symmetrical({
  k: 0.24,
  ax: 65,
  ay: 65,
  w: 32,
  lines: [
    { pts: [[205, 80], ["FX", 80]], w: 30 },
    { pts: [[222, 65], [222, 307]], w: 35 },
  ],
  fills: [
    // the corner block, with a small hole
    { path: "M65 65 H167 V167 H65 Z M100 100 V133 H133 V100 Z", evenodd: true },
    // the small block with a hole
    { path: "M205 205 H307 V307 H205 Z M240 240 H275 V275 H240 Z", evenodd: true },
    // a bar that runs into a curved, tapering point
    { path: "M135 167 H170 V325 Q176 346 222 356 Q190 382 183 425 Q172 472 160 515 Q148 555 135 590 Z" },
  ],
});
// The block pieces are already symmetrical; flipping them again only draws them twice, which is harmless.

const CORNERS: Partial<Record<QrCardBorder, Corner>> = {
  knots: KNOTS,
  "key-frame": KEY_FRAME,
  "lattice-brackets": LATTICE_BRACKETS,
  "two-line-key": TWO_LINE_KEY,
  deco: DECO,
  "key-double": KEY_DOUBLE,
  taper: TAPER,
};

function resolve(v: number | Token, c: Corner, box: BorderBox): number {
  if (typeof v === "number") return v;
  switch (v) {
    case "FX":
      return c.ax + (box.x1 - box.x0) / 2 / c.k;
    case "FY":
      return c.ay + (box.y1 - box.y0) / 2 / c.k;
    case "AX":
      return c.ax + (c.arm ?? 0) / c.k;
    case "AY":
      return c.ay + (c.arm ?? 0) / c.k;
  }
}

function drawCorners(ctx: CanvasRenderingContext2D, c: Corner, box: BorderBox, color: string, tint: string) {
  const boost = Math.min(box.boost, 1.6);
  const places: Array<[number, number, number, number]> = [
    [box.x0, box.y0, 1, 1],
    [box.x1, box.y0, -1, 1],
    [box.x0, box.y1, 1, -1],
    [box.x1, box.y1, -1, -1],
  ];
  ctx.lineJoin = "miter";
  ctx.lineCap = "butt";
  for (const [cx, cy, gx, gy] of places) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(gx * c.k, gy * c.k);
    ctx.translate(-c.ax, -c.ay);
    for (const f of c.fills ?? []) {
      ctx.fillStyle = f.tint ? tint : color;
      ctx.fill(new Path2D(f.path), f.evenodd ? "evenodd" : "nonzero");
    }
    for (const l of c.lines) {
      ctx.beginPath();
      l.pts.forEach(([x, y], i) => {
        const px = resolve(x, c, box);
        const py = resolve(y, c, box);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      if (l.closed) ctx.closePath();
      ctx.strokeStyle = l.tint ? tint : color;
      ctx.lineWidth = (l.w ?? c.w) * boost;
      if (l.dots) {
        ctx.lineCap = "round";
        ctx.setLineDash([0, l.dots]);
      }
      ctx.stroke();
      if (l.dots) {
        ctx.setLineDash([]);
        ctx.lineCap = "butt";
      }
    }
    ctx.restore();
  }
}

// ---------------------------------------------------------------------------
// Drawn ornaments
// ---------------------------------------------------------------------------

/** Run a drawing in a corner's own coordinates: the frame corner is (0, 0), x runs along the top edge and y down the side. */
function inEachCorner(
  ctx: CanvasRenderingContext2D,
  box: BorderBox,
  draw: (corner: "tl" | "tr" | "bl" | "br") => void,
  which: Array<"tl" | "tr" | "bl" | "br"> = ["tl", "tr", "bl", "br"],
) {
  for (const c of which) {
    const gx = c === "tl" || c === "bl" ? 1 : -1;
    const gy = c === "tl" || c === "tr" ? 1 : -1;
    const cx = gx === 1 ? box.x0 : box.x1;
    const cy = gy === 1 ? box.y0 : box.y1;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(gx, gy);
    draw(c);
    ctx.restore();
  }
}

/** A spiral, as points: from the centre outwards. */
function spiral(cx: number, cy: number, r1: number, turns: number, start: number, dir: 1 | -1): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  const steps = Math.round(turns * 28);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const a = start + dir * (1 - t) * turns * Math.PI * 2;
    const r = 1.5 + (r1 - 1.5) * t;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return pts;
}

function leaf(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, len: number, wid: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(len * 0.45, -wid, len, 0);
  ctx.quadraticCurveTo(len * 0.45, wid, 0, 0);
  ctx.fill();
  ctx.restore();
}

function star(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  const p = r * 0.14;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x + p, y - p, x + r, y);
  ctx.quadraticCurveTo(x + p, y + p, x, y + r);
  ctx.quadraticCurveTo(x - p, y + p, x - r, y);
  ctx.quadraticCurveTo(x - p, y - p, x, y - r);
  ctx.closePath();
  ctx.fill();
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function line(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function frame(ctx: CanvasRenderingContext2D, box: BorderBox, inset = 0, radius = 0) {
  ctx.beginPath();
  const x = box.x0 + inset;
  const y = box.y0 + inset;
  const w = box.x1 - box.x0 - inset * 2;
  const h = box.y1 - box.y0 - inset * 2;
  if (radius > 0) ctx.roundRect(x, y, w, h, radius);
  else ctx.rect(x, y, w, h);
  ctx.stroke();
}

/**
 * Scroll corner: on each side of the diagonal the frame line dips into a curl, with a leaf growing off it;
 * a small bud sits where the two curls meet. The corner is (0, 0), x runs along the top edge.
 */
function scrollCorner(ctx: CanvasRenderingContext2D, heavy: boolean) {
  const reach = heavy ? 132 : 122;
  const cx = heavy ? 62 : 58;
  const cy = heavy ? 30 : 27;
  const r = heavy ? 24 : 21;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const flip of [false, true]) {
    ctx.save();
    if (flip) ctx.transform(0, 1, 1, 0, 0, 0);
    // the curl, from its outer end in to its eye
    const start = Math.atan2(-9, r - 2);
    const pts = spiral(cx, cy, r, 1.6, start, -1).reverse();
    ctx.beginPath();
    ctx.moveTo(reach, 0);
    ctx.bezierCurveTo(reach - 22, 0, reach - 30, 12, pts[0][0], pts[0][1]);
    pts.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.stroke();
    // a leaf growing out of the curl, along the frame
    ctx.fillStyle = ctx.strokeStyle;
    leaf(ctx, cx + r * 0.5, cy - r * 0.8, -0.28, heavy ? 36 : 30, heavy ? 8 : 7);
    // a small drop inside the curl
    dot(ctx, cx - 1, cy + 1, heavy ? 3.4 : 3);
    ctx.restore();
  }
  // a bud where the two curls meet
  ctx.fillStyle = ctx.strokeStyle;
  star(ctx, heavy ? 24 : 21, heavy ? 24 : 21, heavy ? 11 : 9);
}

function sideLines(ctx: CanvasRenderingContext2D, box: BorderBox, reach: number) {
  ctx.beginPath();
  ctx.moveTo(box.x0 + reach, box.y0);
  ctx.lineTo(box.x1 - reach, box.y0);
  ctx.moveTo(box.x0 + reach, box.y1);
  ctx.lineTo(box.x1 - reach, box.y1);
  ctx.moveTo(box.x0, box.y0 + reach);
  ctx.lineTo(box.x0, box.y1 - reach);
  ctx.moveTo(box.x1, box.y0 + reach);
  ctx.lineTo(box.x1, box.y1 - reach);
  ctx.stroke();
}

function drawFlourish(ctx: CanvasRenderingContext2D, box: BorderBox, color: string) {
  ctx.lineWidth = 3.4 * Math.min(box.boost, 1.6);
  sideLines(ctx, box, 122);
  ctx.fillStyle = color;
  inEachCorner(ctx, box, () => scrollCorner(ctx, false));
}

function drawOrnate(ctx: CanvasRenderingContext2D, box: BorderBox, color: string) {
  const b = Math.min(box.boost, 1.6);
  ctx.fillStyle = color;
  ctx.lineWidth = 5.2 * b;
  sideLines(ctx, box, 132);
  // a thin line inside the frame, stopping short of the scrolls
  ctx.lineWidth = 2.2 * b;
  ctx.beginPath();
  const g = 17;
  const t = 150;
  ctx.moveTo(box.x0 + t, box.y0 + g);
  ctx.lineTo(box.x1 - t, box.y0 + g);
  ctx.moveTo(box.x0 + t, box.y1 - g);
  ctx.lineTo(box.x1 - t, box.y1 - g);
  ctx.moveTo(box.x0 + g, box.y0 + t);
  ctx.lineTo(box.x0 + g, box.y1 - t);
  ctx.moveTo(box.x1 - g, box.y0 + t);
  ctx.lineTo(box.x1 - g, box.y1 - t);
  ctx.stroke();
  ctx.lineWidth = 4.6 * b;
  inEachCorner(ctx, box, () => scrollCorner(ctx, true));
  // a small diamond in the middle of every side
  const mx = (box.x0 + box.x1) / 2;
  const my = (box.y0 + box.y1) / 2;
  const d = 10;
  for (const [x, y] of [[mx, box.y0], [mx, box.y1], [box.x0, my], [box.x1, my]]) {
    ctx.beginPath();
    ctx.moveTo(x, y - d);
    ctx.lineTo(x + d, y);
    ctx.lineTo(x, y + d);
    ctx.lineTo(x - d, y);
    ctx.closePath();
    ctx.fill();
  }
}

function drawRibbon(ctx: CanvasRenderingContext2D, box: BorderBox, color: string) {
  const b = Math.min(box.boost, 1.6);
  const L = 206;
  ctx.lineWidth = 4.2 * b;
  // the two sides run the whole height; top and bottom stop short of the middle
  ctx.beginPath();
  ctx.moveTo(box.x0, box.y0);
  ctx.lineTo(box.x0, box.y1);
  ctx.moveTo(box.x1, box.y0);
  ctx.lineTo(box.x1, box.y1);
  ctx.moveTo(box.x0, box.y0);
  ctx.lineTo(box.x0 + L, box.y0);
  ctx.moveTo(box.x1 - L, box.y0);
  ctx.lineTo(box.x1, box.y0);
  ctx.moveTo(box.x0, box.y1);
  ctx.lineTo(box.x0 + L, box.y1);
  ctx.moveTo(box.x1 - L, box.y1);
  ctx.lineTo(box.x1, box.y1);
  ctx.stroke();
  // the ribbon in the gap: a chain of thin lens shapes with a small bud in the middle
  const mx = (box.x0 + box.x1) / 2;
  const half = (box.x1 - box.x0) / 2 - L - 22;
  const lobe = half / 2;
  ctx.fillStyle = color;
  ctx.lineWidth = 2.6 * b;
  ctx.lineCap = "round";
  for (const y of [box.y0, box.y1]) {
    for (const sign of [1, -1]) {
      ctx.beginPath();
      for (let i = 0; i <= 80; i++) {
        const t = i / 80;
        const x = t * half * sign;
        const env = 1 - Math.pow(t, 3) * 0.55;
        ctx.lineTo(mx + x, y + Math.sin((t * half * Math.PI) / lobe) * 17 * env);
      }
      ctx.stroke();
      ctx.beginPath();
      for (let i = 0; i <= 80; i++) {
        const t = i / 80;
        const x = t * half * sign;
        const env = 1 - Math.pow(t, 3) * 0.55;
        ctx.lineTo(mx + x, y - Math.sin((t * half * Math.PI) / lobe) * 17 * env);
      }
      ctx.stroke();
      // a thin tail that ends the ribbon
      ctx.lineWidth = 1.8 * b;
      line(ctx, mx + half * sign, y, mx + (half + 30) * sign, y);
      ctx.lineWidth = 2.6 * b;
    }
    ctx.beginPath();
    ctx.lineWidth = 2.4 * b;
    for (const [dx, dy] of [[0, -9], [0, 9], [-9, 0], [9, 0]]) {
      ctx.moveTo(mx + dx + 5, y + dy);
      ctx.arc(mx + dx, y + dy, 5, 0, Math.PI * 2);
    }
    ctx.stroke();
    ctx.lineWidth = 2.6 * b;
  }
}

function drawSparkle(ctx: CanvasRenderingContext2D, box: BorderBox, color: string) {
  const b = Math.min(box.boost, 1.6);
  const s = 14; // pull the frame in a little so the big stars stay on the card
  const x0 = box.x0 + s;
  const y0 = box.y0 + s;
  const x1 = box.x1 - s;
  const y1 = box.y1 - s;
  const my = (y0 + y1) / 2;
  ctx.fillStyle = color;
  ctx.lineWidth = 4 * b;
  ctx.lineCap = "butt";
  // top and bottom
  line(ctx, x0 + 60, y0, x1 - 60, y0);
  line(ctx, x0 + 60, y1, x1 - 60, y1);
  for (const x of [x0, x1]) {
    line(ctx, x, y0 + 150, x, my - 52);
    line(ctx, x, my + 52, x, y1 - 150);
    dot(ctx, x, my - 15, 5.5 * b);
    dot(ctx, x, my + 15, 5.5 * b);
    for (const [y, dir] of [[y0, 1], [y1, -1]] as const) {
      star(ctx, x, y, 32);
      dot(ctx, x, y + dir * 52, 5.5);
      star(ctx, x, y + dir * 86, 15);
      dot(ctx, x, y + dir * 122, 5.5);
    }
  }
}

function sprig(ctx: CanvasRenderingContext2D, color: string, tint: string) {
  // The stem runs from low on the side up and over towards the top edge.
  const P = [
    [6, 104],
    [8, 60],
    [32, 22],
    [96, 8],
  ] as const;
  const at = (t: number): [number, number, number] => {
    const u = 1 - t;
    const x = u * u * u * P[0][0] + 3 * u * u * t * P[1][0] + 3 * u * t * t * P[2][0] + t * t * t * P[3][0];
    const y = u * u * u * P[0][1] + 3 * u * u * t * P[1][1] + 3 * u * t * t * P[2][1] + t * t * t * P[3][1];
    const dx = 3 * u * u * (P[1][0] - P[0][0]) + 6 * u * t * (P[2][0] - P[1][0]) + 3 * t * t * (P[3][0] - P[2][0]);
    const dy = 3 * u * u * (P[1][1] - P[0][1]) + 6 * u * t * (P[2][1] - P[1][1]) + 3 * t * t * (P[3][1] - P[2][1]);
    return [x, y, Math.atan2(dy, dx)];
  };
  ctx.lineCap = "round";
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(P[0][0], P[0][1]);
  ctx.bezierCurveTo(P[1][0], P[1][1], P[2][0], P[2][1], P[3][0], P[3][1]);
  ctx.stroke();
  const stops = [0.12, 0.27, 0.43, 0.6, 0.77];
  stops.forEach((t, i) => {
    const [x, y, a] = at(t);
    const len = 24 - i * 2;
    ctx.fillStyle = i % 2 === 0 ? color : tint;
    leaf(ctx, x, y, a - 0.85, len, 7);
    ctx.fillStyle = i % 2 === 0 ? tint : color;
    leaf(ctx, x, y, a + 0.85, len, 7);
  });
  const [tx, ty, ta] = at(1);
  ctx.fillStyle = color;
  leaf(ctx, tx, ty, ta, 22, 6.5);
  // berries on short stems
  ctx.fillStyle = tint;
  for (const t of [0.5, 0.68]) {
    const [x, y, a] = at(t);
    const bx = x + Math.cos(a - 1.3) * 18;
    const by = y + Math.sin(a - 1.3) * 18;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(bx, by);
    ctx.stroke();
    dot(ctx, bx, by, 3.6);
  }
}

function drawSprig(ctx: CanvasRenderingContext2D, box: BorderBox, color: string, tint: string) {
  const b = Math.min(box.boost, 1.6);
  const reach = 104;
  ctx.lineWidth = 2.8 * b;
  ctx.beginPath();
  ctx.moveTo(box.x0 + reach, box.y0);
  ctx.lineTo(box.x1 - reach, box.y0);
  ctx.moveTo(box.x0 + reach, box.y1);
  ctx.lineTo(box.x1 - reach, box.y1);
  ctx.moveTo(box.x0, box.y0 + reach);
  ctx.lineTo(box.x0, box.y1 - reach);
  ctx.moveTo(box.x1, box.y0 + reach);
  ctx.lineTo(box.x1, box.y1 - reach);
  ctx.stroke();
  inEachCorner(ctx, box, () => sprig(ctx, color, tint));
}

function vine(ctx: CanvasRenderingContext2D, color: string, tint: string) {
  // runs along the top edge, round the corner, and down the side, a few units inside the frame
  const inset = 11;
  ctx.strokeStyle = color;
  ctx.lineCap = "round";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(270, inset);
  ctx.lineTo(52, inset);
  ctx.quadraticCurveTo(inset, inset, inset, 52);
  ctx.lineTo(inset, 320);
  ctx.stroke();
  // leaves alternate on the two sides of the stem, all leaning away from the corner
  for (let i = 0; i < 6; i++) {
    const d = 78 + i * 38;
    const len = 38 - i * 3;
    const wid = 12 - i * 0.8;
    const lean = 0.55;
    ctx.fillStyle = i % 2 === 0 ? color : tint;
    leaf(ctx, d, inset, lean, len, wid); // inward from the top stem
    ctx.fillStyle = i % 2 === 0 ? tint : color;
    leaf(ctx, d + 10, inset, -lean + 0.1, len * 0.55, wid * 0.7); // a small one outward
    ctx.fillStyle = i % 2 === 0 ? tint : color;
    leaf(ctx, inset, d, Math.PI / 2 - lean, len, wid);
    ctx.fillStyle = i % 2 === 0 ? color : tint;
    leaf(ctx, inset, d + 10, Math.PI / 2 + lean - 0.1, len * 0.55, wid * 0.7);
  }
  ctx.fillStyle = color;
  leaf(ctx, 24, 24, Math.PI / 4, 38, 12);
}

function drawVine(ctx: CanvasRenderingContext2D, box: BorderBox, color: string, tint: string) {
  ctx.lineWidth = 2.6 * Math.min(box.boost, 1.6);
  frame(ctx, box);
  inEachCorner(ctx, box, () => vine(ctx, color, tint), ["tr", "bl"]);
}

// ---------------------------------------------------------------------------

/** Draws a decorative border; returns false when the kind is not one of them. */
export function drawArtBorder(
  ctx: CanvasRenderingContext2D,
  kind: QrCardBorder,
  color: string,
  tint: string,
  box: BorderBox,
): boolean {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  try {
    const corner = CORNERS[kind];
    if (corner) {
      drawCorners(ctx, corner, box, color, tint);
      return true;
    }
    switch (kind) {
      case "flourish":
        drawFlourish(ctx, box, color);
        return true;
      case "ornate":
        drawOrnate(ctx, box, color);
        return true;
      case "ribbon":
        drawRibbon(ctx, box, color);
        return true;
      case "sparkle":
        drawSparkle(ctx, box, color);
        return true;
      case "sprig":
        drawSprig(ctx, box, color, tint);
        return true;
      case "vine":
        drawVine(ctx, box, color, tint);
        return true;
      default:
        return false;
    }
  } finally {
    ctx.restore();
  }
}
