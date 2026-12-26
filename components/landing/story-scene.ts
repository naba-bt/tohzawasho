// components/landing/story-scene.ts
// The 3D walk on the home page: one phone, one tablet and one QR card, drawn with three.js and moved by the page's scroll.
// Loaded only in the browser and only when order-story.tsx decides the device can take it. Every stop has the same content as
// a still picture in the page, so nothing depends on this file.
//
// One unit in the scene is one CSS pixel at z = 0, so a device can be placed on the box ("slot") that holds the still picture.
import {
  AmbientLight,
  BufferGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  ExtrudeGeometry,
  Group,
  Material,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  Shape,
  ShapeGeometry,
  SRGBColorSpace,
  Texture,
  TextureLoader,
  WebGLRenderer,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

import { SCREENS } from "./screens";

type Actor = "phone" | "tablet" | "card";

/** Position and size in units of the slot (see `unit` below), turns in radians. */
interface Pose {
  x: number;
  y: number;
  z?: number;
  size: number;
  rx?: number;
  ry?: number;
  rz?: number;
  /** Waiting just outside the screen on this side, whatever the screen's size. */
  out?: "above" | "below" | "right";
}

// Where each thing is at each stop: the opening, then the five steps. Waiting outside the picture is a pose like any other.
const AWAY = {
  cardBelow: { x: -0.2, y: 0, size: 0.8, rx: -0.6, out: "below" },
  cardAbove: { x: -0.3, y: 0, size: 0.8, ry: 0.8, out: "above" },
  tabletRight: { x: 0, y: 0.05, size: 1, ry: -1, out: "right" },
} satisfies Record<string, Pose>;

const POSES: Record<Actor, Pose[]> = {
  tablet: [
    { x: 0.07, y: 0.06, size: 1, rx: 0.08, ry: -0.34, rz: 0.02 },
    AWAY.tabletRight,
    AWAY.tabletRight,
    { x: 0.04, y: 0.04, size: 1.05, rx: 0.06, ry: -0.24 },
    { x: -0.08, y: 0.05, size: 1.04, rx: 0.06, ry: 0.28 },
    { x: 0.07, y: 0.06, size: 1, rx: 0.06, ry: -0.3 },
  ],
  phone: [
    { x: -0.4, y: -0.09, z: 0.28, size: 0.66, ry: 0.34, rz: -0.03 },
    { x: 0.35, y: 0, z: 0.2, size: 0.78, ry: -0.36, rz: 0.04 },
    { x: 0, y: 0, z: 0.05, size: 1, ry: 0.22 },
    { x: -0.47, y: -0.14, z: 0.28, size: 0.56, ry: 0.36 },
    { x: 0.45, y: -0.06, z: 0.28, size: 0.7, ry: -0.3 },
    { x: -0.36, y: -0.04, z: 0.28, size: 0.8, ry: 0.28 },
  ],
  card: [
    AWAY.cardBelow,
    { x: -0.24, y: 0.02, size: 0.84, rx: -0.1, ry: 0.34 },
    AWAY.cardAbove,
    AWAY.cardAbove,
    AWAY.cardAbove,
    AWAY.cardAbove,
  ],
};

/**
 * The walk's own clock. Stop 2 rests from 2 to 2.4 (the words are pinned, the devices stand still), then everything travels to
 * stop 3 from 2.4 to 3. A screen can change during a rest or on the way.
 */
const REST = 0.4;

/**
 * Of the way from one stop to the next (0.4 to 1 on that clock), the part in which the devices move. The words they leave have
 * faded before they get there, and the next words appear when they have gone by.
 */
const GO = 0.46;
const THERE = 0.94;

/** How long the still pictures take to give way to the scene, in ms (order-story.tsx fades them in the same time). */
const HANDOVER = 240;

const SCREENS_BY_STOP: Record<"phone" | "tablet", { from: number; src: string }[]> = {
  phone: [
    { from: 0, src: SCREENS.guestMenu.src },
    { from: 1.74, src: SCREENS.guestDish.src },
    { from: 2.26, src: SCREENS.guestList.src },
    { from: 2.74, src: SCREENS.guestSent.src },
    { from: 4.26, src: SCREENS.guestStatus.src },
    { from: 4.74, src: SCREENS.payment.src },
  ],
  tablet: [
    { from: 0, src: SCREENS.ordersRequest.src },
    { from: 3.24, src: SCREENS.kitchenNew.src },
    { from: 4.24, src: SCREENS.kitchenReady.src },
    { from: 4.76, src: SCREENS.transactions.src },
  ],
};

/** `edge` is the black glass around the screen, `rim` the metal around the glass, `corner` the screen's own corner. */
const PHONE = { w: 780 / 1688, h: 1, edge: 0.0115, rim: 0.0065, depth: 0.05, corner: 0.062, metal: "#a39a91" };
const TABLET = { w: 1, h: 1230 / 1770, edge: 0.022, rim: 0.0045, depth: 0.022, corner: 0.016, metal: "#c9c3bd" };
const CARD = { w: 760 / 1073, h: 1 };

function roundedRect(w: number, h: number, r: number): Shape {
  const x = w / 2;
  const y = h / 2;
  const s = new Shape();
  s.moveTo(-x + r, -y);
  s.lineTo(x - r, -y);
  s.absarc(x - r, -y + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x, y - r);
  s.absarc(x - r, y - r, r, 0, Math.PI / 2, false);
  s.lineTo(-x + r, y);
  s.absarc(-x + r, y - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(-x, -y + r);
  s.absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5, false);
  return s;
}

/** A flat rounded rectangle whose picture fills it from edge to edge. */
function screenGeometry(w: number, h: number, r: number): ShapeGeometry {
  const g = new ShapeGeometry(roundedRect(w, h, r), 20);
  const pos = g.attributes.position;
  const uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / w + 0.5, pos.getY(i) / h + 0.5);
  return g;
}

/**
 * The shadow behind a device: warm, and darkest along its edges. Drawn with the canvas's own shadow, which every browser has
 * (Safari has no `filter` here). The shape itself stays outside the canvas, only its shadow falls in.
 */
function shadowTexture(): CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const x = c.getContext("2d")!;
  x.shadowColor = "#3a2210";
  x.shadowBlur = 48;
  x.shadowOffsetX = 512;
  x.fillRect(50 - 512, 50, 156, 156);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

/** The light of a window on the glass: one soft slanted band. It slides as the device turns. */
function glareTexture(): CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const x = c.getContext("2d")!;
  const g = x.createLinearGradient(0, 256, 256, 0);
  g.addColorStop(0, "rgba(255,255,255,0)");
  g.addColorStop(0.4, "rgba(255,255,255,0)");
  g.addColorStop(0.5, "rgba(255,255,255,0.55)");
  g.addColorStop(0.56, "rgba(255,255,255,0.75)");
  g.addColorStop(0.565, "rgba(255,255,255,0.16)");
  g.addColorStop(0.68, "rgba(255,255,255,0)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  x.fillStyle = g;
  x.fillRect(0, 0, 256, 256);
  return new CanvasTexture(c);
}

/** A critically damped spring: it follows without a jerk when the wheel moves the page in steps, and never overshoots. */
function makeFollower(seconds: number) {
  let value = 0;
  let speed = 0;
  return {
    set(v: number) {
      value = v;
      speed = 0;
    },
    step(target: number, dt: number) {
      const w = 2 / seconds;
      const x = w * dt;
      const k = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
      const change = value - target;
      const t = (speed + w * change) * dt;
      speed = (speed - w * t) * k;
      value = target + (change + t) * k;
      if (Math.abs(target - value) < 0.0002 && Math.abs(speed) < 0.002) {
        value = target;
        speed = 0;
      }
      return value;
    },
    get value() {
      return value;
    },
  };
}

interface StoryOptions {
  canvas: HTMLCanvasElement;
  /** The opening and the five steps, in order. The first child of a step is the part that stays pinned while it rests. */
  sections: HTMLElement[];
  /** The box in each section that holds its still picture. */
  slots: HTMLElement[];
  /** The words of the opening and of each step. They fade before the devices come to their place. */
  words: (HTMLElement | null)[];
  onReady: () => void;
  onFail: () => void;
}

export function startStory({ canvas, sections, slots, words, onReady, onFail }: StoryOptions): () => void {
  // Asked for here, not by three.js, so a browser without (real) WebGL is a quiet no instead of an error in the console.
  const context = canvas.getContext("webgl2", {
    alpha: true,
    antialias: true,
    failIfMajorPerformanceCaveat: true,
    powerPreference: "high-performance",
  });
  if (!context) throw new Error("no WebGL");
  const renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  let ratio = Math.min(window.devicePixelRatio, 2);
  renderer.setPixelRatio(ratio);

  const scene = new Scene();
  const camera = new PerspectiveCamera(26, 1, 10, 20000);
  const bin: { dispose(): void }[] = [renderer];
  const keep = <T extends { dispose(): void }>(thing: T): T => {
    bin.push(thing);
    return thing;
  };

  const pmrem = new PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  scene.environment = keep(pmrem.fromScene(room, 0.04)).texture;
  scene.environmentIntensity = 0.9;
  room.dispose();
  pmrem.dispose();
  scene.add(new AmbientLight(0xffffff, 0.5));
  const key = new DirectionalLight(0xfff1e3, 2.2);
  key.position.set(-0.6, 0.9, 1);
  scene.add(key);

  // ---- the three things -------------------------------------------------------------------------------------------------
  const black = keep(new MeshBasicMaterial({ color: "#0d0b0a" }));
  const softPatch = keep(shadowTexture());
  const lens = keep(new MeshBasicMaterial({ color: "#1c2430" }));
  const add = (group: Group, geometry: BufferGeometry, material: Material, z: number, order: number) => {
    const mesh = new Mesh(keep(geometry), material);
    mesh.position.z = z;
    mesh.renderOrder = order;
    group.add(mesh);
    return mesh;
  };
  const addShadow = (group: Group, w: number, h: number, order: number) => {
    const m = keep(new MeshBasicMaterial({ map: softPatch, transparent: true, opacity: 0.5, depthWrite: false }));
    // At the end of the walk the canvas scrolls away. A shadow fades out before its lower edge, or it would end in a line there.
    m.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("void main() {", "varying vec2 vEdge;\nvoid main() {")
        .replace("#include <project_vertex>", "#include <project_vertex>\nvEdge = gl_Position.yw;");
      shader.fragmentShader = shader.fragmentShader
        .replace("void main() {", "varying vec2 vEdge;\nvoid main() {")
        .replace("#include <map_fragment>", "#include <map_fragment>\ndiffuseColor.a *= smoothstep(-1.0, -0.74, vEdge.x / vEdge.y);");
    };
    const mesh = add(group, new PlaneGeometry(w * 1.62, h * 1.62), m, -0.1, order);
    mesh.position.y = -0.05;
  };

  const makeDevice = (d: typeof PHONE, order: number) => {
    const group = new Group();
    const glass = { w: d.w + d.edge * 2, h: d.h + d.edge * 2, r: d.corner + d.edge };
    const w = glass.w + d.rim * 2;
    const h = glass.h + d.rim * 2;
    addShadow(group, w, h, order);
    const metal = keep(new MeshStandardMaterial({ color: new Color(d.metal), metalness: 1, roughness: 0.3 }));
    // The side is rounded like a real one, so the light runs along it as the device turns.
    const bevel = d.depth * 0.36;
    add(
      group,
      new ExtrudeGeometry(roundedRect(w - bevel * 2, h - bevel * 2, Math.max(glass.r + d.rim - bevel, 0.004)), {
        depth: d.depth - bevel * 2,
        bevelThickness: bevel,
        bevelSize: bevel,
        bevelSegments: 7,
        curveSegments: 24,
      }),
      metal,
      -d.depth + bevel,
      order + 1
    );
    add(group, screenGeometry(glass.w, glass.h, glass.r), black, 0.0006, order + 2);
    // Two layers: the screen on show, and the next one fading in over it.
    const g = keep(screenGeometry(d.w, d.h, d.corner));
    const layers = [0, 1].map((i) => {
      const m = keep(new MeshBasicMaterial({ transparent: true, toneMapped: false, opacity: 0 }));
      const mesh = new Mesh(g, m);
      mesh.position.z = 0.0012 + i * 0.0006;
      mesh.renderOrder = order + 3 + i;
      group.add(mesh);
      return m;
    });
    const glare = keep(glareTexture());
    add(
      group,
      screenGeometry(glass.w, glass.h, glass.r),
      keep(new MeshBasicMaterial({ map: glare, transparent: true, opacity: 0.13, depthWrite: false, toneMapped: false })),
      0.003,
      order + 7
    );
    const button = (side: 1 | -1, y: number, long: number) => {
      const b = add(
        group,
        new ExtrudeGeometry(roundedRect(0.008, long, 0.003), { depth: d.depth * 0.3, bevelThickness: 0.002, bevelSize: 0.002, bevelSegments: 3 }),
        metal,
        -d.depth * 0.65,
        order + 1
      );
      b.position.x = side * (w / 2 + 0.0005);
      b.position.y = y;
    };
    const dot = (radius: number, x: number, y: number, material: Material, z: number) => {
      const m = add(group, screenGeometry(radius * 2, radius * 2, radius * 0.999), material, z, order + 6);
      m.position.x = x;
      m.position.y = y;
    };
    if (d === PHONE) {
      button(1, 0.2, 0.1);
      button(-1, 0.25, 0.062);
      button(-1, 0.165, 0.062);
      dot(0.0092, 0, d.h / 2 - 0.0245, black, 0.0024);
      dot(0.0038, 0, d.h / 2 - 0.0245, lens, 0.0026);
    } else {
      dot(0.0042, 0, d.h / 2 + d.edge / 2, lens, 0.0024);
    }
    scene.add(group);
    return { group, layers, glare };
  };

  const tablet = makeDevice(TABLET, 0);
  const phone = makeDevice(PHONE, 10);
  const cardFace = keep(new MeshBasicMaterial({ toneMapped: false }));
  const card = new Group();
  {
    addShadow(card, CARD.w, CARD.h, 5);
    const paper = keep(new MeshStandardMaterial({ color: "#ffffff", roughness: 0.9 }));
    add(card, new ExtrudeGeometry(roundedRect(CARD.w, CARD.h, 0.02), { depth: 0.008, bevelEnabled: false }), paper, -0.009, 6);
    add(card, screenGeometry(CARD.w, CARD.h, 0.02), cardFace, 0.0008, 7);
    // The wooden block the card stands in.
    const wood = keep(new MeshStandardMaterial({ color: "#5c3319", roughness: 0.55 }));
    const block = add(
      card,
      new ExtrudeGeometry(roundedRect(0.52, 0.07, 0.012), { depth: 0.14, bevelThickness: 0.006, bevelSize: 0.006, bevelSegments: 2 }),
      wood,
      -0.075,
      8
    );
    block.position.y = -CARD.h / 2 - 0.012;
    scene.add(card);
  }
  const groups: Record<Actor, Group> = { phone: phone.group, tablet: tablet.group, card };

  // ---- pictures ---------------------------------------------------------------------------------------------------------
  const loader = new TextureLoader();
  const pictures = new Map<string, Texture>();
  const sharp = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const load = async (src: string) => {
    if (pictures.has(src)) return;
    const t = await loader.loadAsync(src);
    t.colorSpace = SRGBColorSpace;
    t.anisotropy = sharp;
    // Decoded before it is handed to the graphics card, so a new screen never stops the scroll.
    await (t.image as HTMLImageElement).decode?.().catch(() => {});
    if (stopped) return t.dispose();
    pictures.set(src, keep(t));
    renderer.initTexture(t);
    wake();
  };

  // ---- layout -----------------------------------------------------------------------------------------------------------
  let width = 0;
  let height = 0;
  let narrow = false;
  /**
   * For each stop: where the page's scroll arrives at it and leaves it again, and its slot's centre and unit while the stop is
   * pinned to the top of the screen. `hold` is how long its words still stand still after that (narrow screens).
   */
  let stops: { arrive: number; leave: number; hold: number; x: number; y: number; unit: number; side: 1 | -1 }[] = [];

  /** The opening's still pictures: where they are and how wide. The devices start exactly there. */
  const flat: Partial<Record<Actor, { x: number; y: number; scale: number }>> = {};

  const measure = () => {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    if (!width || !height) return;
    // One column: the words of a step stand below its devices, not beside them.
    const step = sections[1].querySelector('[data-story="pinned"]');
    narrow = !!step && !getComputedStyle(step).gridTemplateColumns.includes(" ");
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.position.z = height / 2 / Math.tan(MathUtils.degToRad(camera.fov / 2));
    camera.updateProjectionMatrix();
    stops = sections.map((section, i) => {
      const s = section.getBoundingClientRect();
      const pinned = section.querySelector<HTMLElement>('[data-story="pinned"]') ?? section;
      const p = pinned.getBoundingClientRect();
      const b = slots[i].getBoundingClientRect();
      const arrive = s.top + window.scrollY;
      const rest = s.height - p.height;
      // On a narrow screen the words stand below the devices. They fade out in their place, before the page moves them up
      // over the devices. The last step leaves together with its devices.
      const hold = narrow && i < sections.length - 1 ? Math.min(height * 0.18, rest * 0.5) : 0;
      return {
        arrive,
        leave: arrive + rest - hold,
        hold,
        x: b.left + b.width / 2 - width / 2,
        y: height / 2 - (b.top - p.top + b.height / 2),
        // A slot is as large as a 1.25 by 1 box that fits in it.
        unit: Math.min(b.width / 1.25, b.height),
        // The poses are made for a slot on the right of its words. On the left they are mirrored, so they still face the words.
        side: b.left + b.width / 2 < width * 0.45 ? -1 : 1,
      };
    });
    const top = sections[0].getBoundingClientRect().top;
    ([["tablet", TABLET], ["phone", PHONE]] as const).forEach(([actor, d], i) => {
      const box = slots[0].children[i]?.getBoundingClientRect();
      if (!box?.width) return;
      flat[actor] = {
        x: box.left + box.width / 2 - width / 2,
        y: height / 2 - (box.top - top + box.height / 2),
        scale: box.width / (d.w + 2 * (d.edge + d.rim)),
      };
    });
    wake();
  };

  /** Where the page is on the walk's clock (see REST). */
  const progress = () => {
    const y = window.scrollY;
    for (let i = stops.length - 1; i >= 0; i--) {
      const { arrive, leave } = stops[i];
      if (y < arrive && i > 0) continue;
      const next = stops[i + 1];
      if (y <= leave || !next) return i + REST * MathUtils.clamp((y - arrive) / Math.max(leave - arrive, 1), 0, 1);
      return i + REST + (1 - REST) * MathUtils.clamp((y - leave) / Math.max(next.arrive - leave, 1), 0, 1);
    }
    return 0;
  };

  // ---- drawing ----------------------------------------------------------------------------------------------------------
  const spot = (pose: Pose, stop: (typeof stops)[number]) => {
    const reach = pose.size * stop.unit * 0.8;
    return {
      x: pose.out === "right" ? width / 2 + reach : stop.x + pose.x * stop.unit * stop.side,
      y: pose.out === "below" ? -height / 2 - reach : pose.out === "above" ? height / 2 + reach : stop.y + pose.y * stop.unit,
    };
  };

  /** 0 while the devices still lie flat over the still pictures, 1 when they have turned into the scene. */
  let intro = 0;

  const place = (actor: Actor, p: number) => {
    const i = Math.min(Math.floor(p), stops.length - 2);
    const t = MathUtils.smoothstep(p - i, GO, THERE);
    const a = POSES[actor][i];
    const b = POSES[actor][i + 1];
    const mix = (from = 0, to = 0) => MathUtils.lerp(from, to, t);
    const unit = mix(stops[i].unit, stops[i + 1].unit);
    // On the way a device comes a little closer and swings, instead of sliding along a ruler. While it rests it keeps turning
    // very slowly with the scroll.
    const lift = Math.sin(t * Math.PI);
    const drift = (p - i - REST / 2 - t) * 0.07;
    const [sa, sb] = [stops[i].side, stops[i + 1].side];
    const g = groups[actor];
    const from = spot(a, stops[i]);
    const to = spot(b, stops[i + 1]);
    const start = intro < 1 ? flat[actor] : undefined;
    // While it still lies flat, the phone is in front of the tablet.
    const z = (mix(a.z, b.z) + lift * 0.14) * unit * intro + (start && actor === "phone" ? 0.08 * unit * (1 - intro) : 0);
    // What comes closer to the camera also moves away from the middle of the window. `near` takes that back, so the devices
    // stand on their slot in the same way on every screen.
    const near = 1 - z / camera.position.z;
    let x = mix(from.x, to.x);
    let y = mix(from.y, to.y);
    let size = mix(a.size, b.size) * unit;
    if (start) {
      x = MathUtils.lerp(start.x, x, intro);
      y = MathUtils.lerp(start.y, y, intro);
      size = MathUtils.lerp(start.scale * near, size, intro);
    }
    g.position.set(x * near, y * near, z);
    g.rotation.set(
      (mix(a.rx, b.rx) - lift * 0.05) * intro,
      (mix((a.ry ?? 0) * sa, (b.ry ?? 0) * sb) + drift) * intro,
      mix((a.rz ?? 0) * sa, (b.rz ?? 0) * sb) * intro
    );
    g.scale.setScalar(size);
  };

  /**
   * A screen changes the way it does in the hand: it is triggered when the walk passes a point, then fades by the clock. Tied to
   * the scroll it would stop half way, with two screens showing through each other.
   */
  const FADE = 0.36;
  const screens = { phone: { on: "", next: "", t: 0 }, tablet: { on: "", next: "", t: 0 } };
  const show = (which: "phone" | "tablet", p: number, dt: number): boolean => {
    const list = SCREENS_BY_STOP[which];
    let i = list.length - 1;
    while (i > 0 && p < list[i].from) i--;
    const wanted = list[i].src;
    const state = screens[which];
    if (!pictures.has(state.on)) state.on = wanted;
    if (!state.next && wanted !== state.on && pictures.has(wanted)) {
      state.next = wanted;
      state.t = 0;
    }
    if (state.next) {
      state.t += dt / FADE;
      if (state.t >= 1) {
        state.on = state.next;
        state.next = "";
      }
    }
    const [under, over] = (which === "phone" ? phone : tablet).layers;
    const set = (m: MeshBasicMaterial, src: string, opacity: number) => {
      const map = pictures.get(src) ?? null;
      if (map && m.map !== map) {
        const first = !m.map;
        m.map = map;
        if (first) m.needsUpdate = true;
      }
      m.opacity = map ? opacity : 0;
    };
    set(under, state.on, 1);
    set(over, state.next, state.next ? MathUtils.smoothstep(state.t, 0, 1) : 0);
    return state.next !== "" || (wanted !== state.on && pictures.has(wanted));
  };

  // The phone answers a little faster than the tablet behind it, which gives the picture depth.
  const follow: Record<Actor, ReturnType<typeof makeFollower>> = {
    phone: makeFollower(0.26),
    card: makeFollower(0.28),
    tablet: makeFollower(0.34),
  };
  let last = 0;
  let frame = 0;
  let stopped = false;
  let visible = true;
  let ready = false;
  let began = 0;
  let slow = 0;
  let heavy = 0;

  const draw = (now: number) => {
    frame = 0;
    if (stopped || !visible || !stops.length) return;
    const gap = last ? now - last : 16;
    last = now;
    // First draw fewer pixels on a device that cannot keep up, then give up: the still pictures take over.
    heavy = gap > 24 && gap < 1000 ? heavy + 1 : Math.max(0, heavy - 0.5);
    if (heavy > 14 && ratio > 1) {
      ratio = Math.max(1, ratio * 0.75);
      heavy = 0;
      renderer.setPixelRatio(ratio);
      renderer.setSize(width, height, false);
    }
    slow = gap > 90 && gap < 1000 ? slow + 1 : Math.max(0, slow - 1);
    if (slow > 12) return fail();

    const target = progress();
    const dt = Math.min(gap, 50) / 1000;
    let moving = false;
    (Object.keys(groups) as Actor[]).forEach((a) => {
      const p = follow[a].step(target, dt);
      if (p !== target) moving = true;
      place(a, p);
    });
    if (ready && intro < 1) {
      // The devices lie flat, exactly over the still pictures, until those have faded out. Then they turn.
      began ||= now + HANDOVER;
      const t = Math.min(Math.max(now - began, 0) / 1300, 1);
      intro = 1 - Math.pow(1 - t, 4);
      moving = true;
    }
    if (show("phone", follow.phone.value, dt)) moving = true;
    if (show("tablet", follow.tablet.value, dt)) moving = true;
    phone.glare.offset.x = -phone.group.rotation.y * 0.55;
    tablet.glare.offset.x = -tablet.group.rotation.y * 0.55;
    renderer.render(scene, camera);

    words.forEach((el, i) => {
      if (!el) return;
      const past = (window.scrollY - stops[i].leave) / height;
      const { hold } = stops[i];
      const [from, to] = hold ? [0, hold / height] : [0.03, 0.23];
      const out = i === stops.length - 1 ? 1 : 1 - MathUtils.smoothstep(past, from, to);
      // The devices change sides between two steps. The next words wait until they have gone by.
      const near = (window.scrollY - stops[i].arrive) / height;
      const crossed = i > 0 && !narrow && stops[i - 1].side !== stops[i].side;
      el.style.opacity = String(crossed ? Math.min(out, MathUtils.smoothstep(near, -0.25, -0.05)) : out);
    });

    if (moving) wake();
    else last = 0;
  };
  const wake = () => {
    if (!frame && !stopped && visible) frame = requestAnimationFrame(draw);
  };

  const fail = () => {
    stop();
    onFail();
  };
  const lost = (e: Event) => {
    e.preventDefault();
    fail();
  };

  const resize = new ResizeObserver(measure);
  resize.observe(canvas);
  sections.forEach((s) => resize.observe(s));
  const seen = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    last = 0;
    wake();
  });
  seen.observe(canvas);
  window.addEventListener("scroll", wake, { passive: true });
  canvas.addEventListener("webglcontextlost", lost);

  function stop() {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    resize.disconnect();
    seen.disconnect();
    window.removeEventListener("scroll", wake);
    canvas.removeEventListener("webglcontextlost", lost);
    words.forEach((el) => el && (el.style.opacity = ""));
    bin.reverse().forEach((thing) => thing.dispose());
  }

  // The opening's two screens first, then the rest one by one.
  void (async () => {
    try {
      await Promise.all([load(SCREENS.guestMenu.src), load(SCREENS.ordersRequest.src), load(SCREENS.qrCard.src)]);
      if (stopped) return;
      cardFace.map = pictures.get(SCREENS.qrCard.src)!;
      cardFace.needsUpdate = true;
      measure();
      const start = progress();
      Object.values(follow).forEach((f) => f.set(start));
      // Someone who arrives in the middle of the walk does not need the opening's turn.
      if (start > 0.2) intro = 1;
      if (!ready) {
        ready = true;
        requestAnimationFrame(() => !stopped && onReady());
      }
      for (const { src } of [...SCREENS_BY_STOP.phone, ...SCREENS_BY_STOP.tablet]) {
        await load(src);
        wake();
      }
    } catch {
      if (!stopped) fail();
    }
  })();

  return stop;
}
