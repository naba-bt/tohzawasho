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
    { x: 0.1, y: 0.06, size: 1.02, rx: 0.08, ry: -0.34, rz: 0.02 },
    AWAY.tabletRight,
    AWAY.tabletRight,
    { x: 0.06, y: 0.04, size: 1.1, rx: 0.06, ry: -0.24 },
    { x: -0.08, y: 0.05, size: 1.04, rx: 0.06, ry: 0.28 },
    { x: 0.1, y: 0.06, size: 1.02, rx: 0.06, ry: -0.3 },
  ],
  phone: [
    { x: -0.4, y: -0.09, z: 0.28, size: 0.66, ry: 0.34, rz: -0.03 },
    { x: 0.32, y: 0, z: 0.2, size: 0.78, ry: -0.36, rz: 0.04 },
    { x: 0, y: 0, z: 0.05, size: 1, ry: 0.22 },
    { x: -0.47, y: -0.14, z: 0.28, size: 0.56, ry: 0.36 },
    { x: 0.42, y: -0.06, z: 0.28, size: 0.7, ry: -0.3 },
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

/** Which screen each device shows, and from which point of the walk (1.5 is halfway between stop 1 and stop 2). */
const SCREENS_BY_STOP: Record<"phone" | "tablet", { from: number; src: string }[]> = {
  phone: [
    { from: 0, src: SCREENS.guestMenu.src },
    { from: 1.5, src: SCREENS.guestDish.src },
    { from: 2.12, src: SCREENS.guestList.src },
    { from: 2.55, src: SCREENS.guestSent.src },
    { from: 3.5, src: SCREENS.guestStatus.src },
    { from: 4.5, src: SCREENS.payment.src },
  ],
  tablet: [
    { from: 0, src: SCREENS.ordersRequest.src },
    { from: 2.98, src: SCREENS.kitchenNew.src },
    { from: 3.5, src: SCREENS.kitchenReady.src },
    { from: 4.5, src: SCREENS.transactions.src },
  ],
};

const PHONE = { w: 780 / 1688, h: 1, edge: 0.016, depth: 0.05, corner: 0.062 };
const TABLET = { w: 1, h: 1230 / 1770, edge: 0.024, depth: 0.026, corner: 0.022 };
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
  const g = new ShapeGeometry(roundedRect(w, h, r), 10);
  const pos = g.attributes.position;
  const uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / w + 0.5, pos.getY(i) / h + 0.5);
  return g;
}

/** A soft dark patch behind a device. A real shadow map would cost far more on a phone. */
function shadowTexture(): CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const x = c.getContext("2d")!;
  x.filter = "blur(9px)";
  x.fillStyle = "#000";
  x.fillRect(27, 27, 74, 74);
  return new CanvasTexture(c);
}

interface StoryOptions {
  canvas: HTMLCanvasElement;
  /** The opening and the five steps, in order. */
  sections: HTMLElement[];
  /** The box in each section that holds its still picture. */
  slots: HTMLElement[];
  /** The words of each step, or null. On a narrow screen they sit under the devices, so they fade before they reach them. */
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
    powerPreference: "low-power",
  });
  if (!context) throw new Error("no WebGL");
  const renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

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
  scene.environmentIntensity = 0.7;
  room.dispose();
  pmrem.dispose();
  scene.add(new AmbientLight(0xffffff, 0.5));
  const key = new DirectionalLight(0xfff1e3, 2.2);
  key.position.set(-0.6, 0.9, 1);
  scene.add(key);

  // ---- the three things -------------------------------------------------------------------------------------------------
  const body = keep(new MeshStandardMaterial({ color: new Color("#2b2421"), metalness: 0.75, roughness: 0.32 }));
  const black = keep(new MeshBasicMaterial({ color: "#0d0b0a" }));
  const softPatch = keep(shadowTexture());
  const add = (group: Group, geometry: BufferGeometry, material: Material, z: number, order: number) => {
    const mesh = new Mesh(keep(geometry), material);
    mesh.position.z = z;
    mesh.renderOrder = order;
    group.add(mesh);
    return mesh;
  };
  const addShadow = (group: Group, w: number, h: number, order: number) => {
    const m = keep(new MeshBasicMaterial({ map: softPatch, transparent: true, opacity: 0.4, depthWrite: false }));
    const mesh = add(group, new PlaneGeometry(w * 1.62, h * 1.62), m, -0.1, order);
    mesh.position.y = -0.05;
  };

  const makeDevice = (d: typeof PHONE, order: number) => {
    const group = new Group();
    const w = d.w + d.edge * 2;
    const h = d.h + d.edge * 2;
    addShadow(group, w, h, order);
    const bevel = d.depth * 0.22;
    add(
      group,
      new ExtrudeGeometry(roundedRect(w - bevel * 2, h - bevel * 2, d.corner), {
        depth: d.depth - bevel * 2,
        bevelThickness: bevel,
        bevelSize: bevel,
        bevelSegments: 3,
        curveSegments: 14,
      }),
      body,
      -d.depth + bevel,
      order + 1
    );
    add(group, screenGeometry(w - bevel * 1.6, h - bevel * 1.6, d.corner), black, 0.0008, order + 2);
    // Two layers: the screen on show, and the next one fading in over it.
    const g = keep(screenGeometry(d.w, d.h, Math.max(d.corner - d.edge * 0.6, 0.01)));
    const layers = [0, 1].map((i) => {
      const m = keep(new MeshBasicMaterial({ transparent: true, toneMapped: false, opacity: 0 }));
      const mesh = new Mesh(g, m);
      mesh.position.z = 0.0016 + i * 0.0008;
      mesh.renderOrder = order + 3 + i;
      group.add(mesh);
      return m;
    });
    scene.add(group);
    return { group, layers };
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
    const wood = keep(new MeshStandardMaterial({ color: "#A26635", roughness: 0.6 }));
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
    if (stopped) return t.dispose();
    pictures.set(src, keep(t));
    renderer.initTexture(t);
    wake();
  };

  // ---- layout -----------------------------------------------------------------------------------------------------------
  let width = 0;
  let height = 0;
  let narrow = false;
  /** For each stop: its centre on the page, and its slot's centre and unit with the stop in the middle of the screen. */
  let stops: { centre: number; x: number; y: number; unit: number }[] = [];

  const measure = () => {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    if (!width || !height) return;
    narrow = width < 1024;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.position.z = height / 2 / Math.tan(MathUtils.degToRad(camera.fov / 2));
    camera.updateProjectionMatrix();
    stops = sections.map((section, i) => {
      const s = section.getBoundingClientRect();
      const b = slots[i].getBoundingClientRect();
      const middle = s.top + s.height / 2;
      return {
        centre: middle + window.scrollY,
        x: b.left + b.width / 2 - width / 2,
        y: middle - (b.top + b.height / 2),
        // A slot is as large as a 1.25 by 1 box that fits in it.
        unit: Math.min(b.width / 1.25, b.height),
      };
    });
    wake();
  };

  /** 0 at the opening, 5 at the last step, and everything between. */
  const progress = () => {
    const v = window.scrollY + height / 2;
    if (v <= stops[0].centre) return 0;
    for (let i = 1; i < stops.length; i++) {
      if (v <= stops[i].centre) return i - 1 + (v - stops[i - 1].centre) / (stops[i].centre - stops[i - 1].centre);
    }
    return stops.length - 1;
  };

  // ---- drawing ----------------------------------------------------------------------------------------------------------
  const spot = (pose: Pose, stop: (typeof stops)[number]) => {
    const reach = pose.size * stop.unit * 0.8;
    return {
      x: pose.out === "right" ? width / 2 + reach : stop.x + pose.x * stop.unit,
      y: pose.out === "below" ? -height / 2 - reach : pose.out === "above" ? height / 2 + reach : stop.y + pose.y * stop.unit,
    };
  };

  const place = (actor: Actor, p: number) => {
    const i = Math.min(Math.floor(p), stops.length - 2);
    const f = p - i;
    // Rests around each stop, travels between them. A little turn never stops, so scrolling always answers.
    const t = MathUtils.smootherstep(f, 0.16, 0.84);
    const a = POSES[actor][i];
    const b = POSES[actor][i + 1];
    const mix = (from = 0, to = 0) => MathUtils.lerp(from, to, t);
    const unit = mix(stops[i].unit, stops[i + 1].unit);
    const drift = (p - Math.round(p)) * 0.16;
    const g = groups[actor];
    const from = spot(a, stops[i]);
    const to = spot(b, stops[i + 1]);
    // An opening taller than the screen starts with its middle below the middle of the screen: the devices scroll with it.
    const below = Math.max(0, stops[0].centre - window.scrollY - height / 2);
    g.position.set(
      mix(from.x, to.x),
      mix(from.y, to.y) - below,
      mix(a.z, b.z) * unit
    );
    g.rotation.set(mix(a.rx, b.rx), mix(a.ry, b.ry) + drift, mix(a.rz, b.rz));
    g.scale.setScalar(mix(a.size, b.size) * unit);
  };

  const show = (which: "phone" | "tablet", p: number) => {
    const list = SCREENS_BY_STOP[which];
    let i = list.length - 1;
    while (i > 0 && p < list[i].from) i--;
    const next = list[i + 1];
    const fade = next ? MathUtils.smoothstep(p, next.from - 0.09, next.from) : 0;
    const [under, over] = (which === "phone" ? phone : tablet).layers;
    const set = (m: MeshBasicMaterial, src: string | undefined, opacity: number) => {
      const map = (src && pictures.get(src)) || null;
      if (map && m.map !== map) {
        const first = !m.map;
        m.map = map;
        if (first) m.needsUpdate = true;
      }
      m.opacity = map ? opacity : 0;
    };
    set(under, list[i].src, 1);
    set(over, next?.src, fade);
  };

  let current = 0;
  let last = 0;
  let frame = 0;
  let stopped = false;
  let visible = true;
  let ready = false;
  let slow = 0;

  const draw = (now: number) => {
    frame = 0;
    if (stopped || !visible || !stops.length) return;
    const gap = last ? now - last : 16;
    last = now;
    // Give up on a device that cannot keep up: the still pictures take over.
    slow = gap > 90 && gap < 1000 ? slow + 1 : Math.max(0, slow - 1);
    if (slow > 12) return fail();

    const target = progress();
    current += (target - current) * (1 - Math.exp(-Math.min(gap, 64) / 90));
    if (Math.abs(target - current) < 0.0005) current = target;
    (Object.keys(groups) as Actor[]).forEach((a) => place(a, current));
    show("phone", current);
    show("tablet", current);
    renderer.render(scene, camera);

    const v = window.scrollY + height / 2;
    words.forEach((el, i) => {
      if (!el) return;
      const past = (v - stops[i].centre) / height;
      el.style.opacity = narrow ? String(1 - MathUtils.smoothstep(past, 0.08, 0.3)) : "";
    });

    if (current !== target) wake();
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
      current = progress();
      if (!ready) {
        ready = true;
        requestAnimationFrame(() => !stopped && onReady());
      }
      for (const { src } of [...SCREENS_BY_STOP.phone, ...SCREENS_BY_STOP.tablet]) await load(src);
    } catch {
      if (!stopped) fail();
    }
  })();

  return stop;
}
