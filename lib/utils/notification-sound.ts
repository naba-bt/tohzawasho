/**
 * The staff screens' sounds, made with the Web Audio API (no audio files), and whether sound can play at all
 * (plan "staff notifications", 5.2: findings A1, A2, A3, A5).
 *
 * Browsers only let a page make sound after the person has touched it (autoplay rules). So:
 * - one AudioContext for the whole tab, created and resumed by `unlockSound()`, which runs on ANY tap or key press
 *   anywhere in the staff app (`installSoundUnlock`), not only on the Orders page;
 * - a page the person already touched earlier in this tab (sticky activation) may resume without a new tap;
 * - the context is "suspended" or, on iPhones, "interrupted" after a call, a lock or another app's audio; it is
 *   resumed on the next tap and checked again when the screen comes back;
 * - `getSoundState()` / `onSoundStateChange()` tell the "Sound is off" bar whether to show.
 *
 * On iPhones the ringer switch mutes Web Audio unless the page's audio session is "playback" (Safari 17 and later).
 * Vibration (Android only) goes with each sound.
 */

type ToneConfig = {
  frequency: number;
  duration: number; // seconds
  offset: number; // seconds from start
  type: OscillatorType;
  volume: number; // 0–1, before the master gain
};

export type SoundState = "on" | "off";

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let touched = false;
const watchers = new Set<(state: SoundState) => void>();

const hasBeenActive = () =>
  touched || (typeof navigator !== "undefined" && (navigator as { userActivation?: { hasBeenActive?: boolean } }).userActivation?.hasBeenActive === true);

/** "on" only when a sound played now would be heard by the browser's rules. */
export function getSoundState(): SoundState {
  return ctx?.state === "running" ? "on" : "off";
}

function announce() {
  const state = getSoundState();
  for (const fn of watchers) fn(state);
}

/** Hear every change of the sound state. Returns a function that stops listening. */
export function onSoundStateChange(fn: (state: SoundState) => void): () => void {
  watchers.add(fn);
  return () => {
    watchers.delete(fn);
  };
}

function getContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  // Never before the person has touched the page: the browser would refuse it and log an error.
  if (!ctx && !hasBeenActive()) return null;
  if (ctx) return ctx;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    // iPhones: play even with the ringer switch on silent (Safari 17+; ignored elsewhere).
    const session = (navigator as { audioSession?: { type?: string } }).audioSession;
    if (session) {
      try {
        session.type = "playback";
      } catch {
        // not allowed here: the switch still mutes it
      }
    }
    ctx = new AudioCtx();
    // A compressor in front of the speakers lets the chimes be loud without crackling.
    const compressor = ctx.createDynamicsCompressor();
    compressor.connect(ctx.destination);
    master = ctx.createGain();
    master.gain.value = 0.9;
    master.connect(compressor);
    ctx.onstatechange = announce;
    return ctx;
  } catch {
    return null;
  }
}

/** Make sound possible. Call from a tap or key press (the browser counts it as the person's choice). */
export function unlockSound(): void {
  touched = true;
  const context = getContext();
  if (context && context.state !== "running" && context.state !== "closed") {
    context.resume().then(announce, announce);
  }
  announce();
}

/** Kept for the screens that already call it on their own taps. */
export const primeAudioContext = unlockSound;

/**
 * Unlock the sound on any tap or key press anywhere, and check again when the screen comes back (a context the page
 * was allowed to use can often resume without a new tap). Returns a function that removes the listeners.
 *
 * On the CLICK, not on pointerdown: turning sound on hides the "Sound is off" line, and the page moves up. Done on
 * pointerdown, that happened between the finger going down and coming up, so the tap landed on whatever moved under it
 * and was lost (found by the PR 3 simulation). At the click the browser still counts the tap as the person's own, and
 * the line goes after the tap has done its job.
 */
export function installSoundUnlock(): () => void {
  const onGesture = () => unlockSound();
  const onVisible = () => {
    if (document.visibilityState !== "visible") return;
    const context = getContext();
    if (context && context.state !== "running" && context.state !== "closed") context.resume().then(announce, announce);
    announce();
  };
  document.addEventListener("click", onGesture, true);
  document.addEventListener("keydown", onGesture, true);
  document.addEventListener("visibilitychange", onVisible);
  onVisible();
  return () => {
    document.removeEventListener("click", onGesture, true);
    document.removeEventListener("keydown", onGesture, true);
    document.removeEventListener("visibilitychange", onVisible);
  };
}

function playTones(tones: ToneConfig[]) {
  try {
    const context = getContext();
    if (!context || !master) return;
    const out = master;
    const schedule = () => {
      const now = context.currentTime;
      for (const { frequency, duration, offset, type, volume } of tones) {
        const osc = context.createOscillator();
        const gain = context.createGain();
        osc.connect(gain);
        gain.connect(out);
        osc.type = type;
        osc.frequency.setValueAtTime(frequency, now + offset);
        // Envelope: silent → quick attack → hold → fade out
        gain.gain.setValueAtTime(0, now + offset);
        gain.gain.linearRampToValueAtTime(volume, now + offset + 0.012);
        gain.gain.setValueAtTime(volume, now + offset + duration - 0.05);
        gain.gain.linearRampToValueAtTime(0, now + offset + duration);
        osc.start(now + offset);
        osc.stop(now + offset + duration);
      }
    };
    if (context.state === "running") schedule();
    else context.resume().then(schedule, () => {});
  } catch {
    // Silently ignore: the screen still shows what arrived
  }
}

function vibrate(pattern: number[]) {
  if (!hasBeenActive()) return;
  try {
    navigator.vibrate?.(pattern);
  } catch {
    // Not supported
  }
}

// A short motif played `times` times, `gap` seconds apart.
const repeat = (motif: ToneConfig[], length: number, times: number): ToneConfig[] =>
  Array.from({ length: times }, (_, i) => motif.map((t) => ({ ...t, offset: t.offset + i * length }))).flat();

/** A new order: two bright rising notes, twice (about a second). */
export function playNewOrderSound() {
  playTones(
    repeat(
      [
        { frequency: 784, duration: 0.2, offset: 0, type: "sine", volume: 0.6 },
        { frequency: 1047, duration: 0.26, offset: 0.22, type: "sine", volume: 0.6 },
      ],
      0.62,
      2,
    ),
  );
  vibrate([150, 80, 150, 300, 150, 80, 150]);
}

/** Someone is asking the owner something: three softer notes, up and back, twice (a different shape from an order). */
export function playRequestSound() {
  playTones(
    repeat(
      [
        { frequency: 523, duration: 0.17, offset: 0, type: "triangle", volume: 0.7 },
        { frequency: 698, duration: 0.17, offset: 0.2, type: "triangle", volume: 0.7 },
        { frequency: 880, duration: 0.24, offset: 0.4, type: "triangle", volume: 0.7 },
      ],
      0.85,
      2,
    ),
  );
  vibrate([80, 50, 80, 50, 160, 300, 80, 50, 80, 50, 160]);
}

/** A table is calling a waiter: a bell-like "ding-dong", twice (unlike an order or a request). */
export function playCallSound() {
  playTones(
    repeat(
      [
        { frequency: 1319, duration: 0.32, offset: 0, type: "sine", volume: 0.6 },
        { frequency: 1047, duration: 0.45, offset: 0.34, type: "sine", volume: 0.6 },
      ],
      0.95,
      2,
    ),
  );
  vibrate([300, 120, 300, 400, 300, 120, 300]);
}

/** A dish is ready: one bright ping. */
export function playItemReadySound() {
  playTones([{ frequency: 1047, duration: 0.28, offset: 0, type: "sine", volume: 0.55 }]);
  vibrate([150]);
}

/** A payment came in: three quick rising notes. */
export function playPaymentSound() {
  playTones([
    { frequency: 523, duration: 0.12, offset: 0, type: "sine", volume: 0.5 },
    { frequency: 659, duration: 0.12, offset: 0.15, type: "sine", volume: 0.5 },
    { frequency: 784, duration: 0.24, offset: 0.3, type: "sine", volume: 0.55 },
  ]);
  vibrate([80, 40, 80, 40, 80]);
}
