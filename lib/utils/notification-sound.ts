/**
 * Notification sounds using the Web Audio API (no audio files required).
 * Falls back silently on browsers that do not support AudioContext, or when
 * the browser blocks audio.
 *
 * Mobile fix: we keep a singleton AudioContext and resume it on the first
 * user gesture. Creating a new AudioContext per sound call leaves it in
 * "suspended" state on Chrome Android, which silently drops all audio.
 *
 * Vibration uses navigator.vibrate() — supported on Android Chrome/Firefox.
 * Silently ignored on iOS/Safari.
 */

type ToneConfig = {
  frequency: number;
  duration: number; // seconds
  offset: number; // seconds from start
  type: OscillatorType;
  volume: number; // 0–1
};

// ── Singleton AudioContext ────────────────────────────────────────────────────

let _ctx: AudioContext | null = null;
/**
 * True only after the user has interacted with the page at least once.
 * We must not create an AudioContext (or call vibrate) before this — Chrome's
 * autoplay policy will block both and log console errors.
 */
let _primed = false;

function getAudioContext(): AudioContext | null {
  // Never create an AudioContext before the first user gesture.
  if (!_primed) return null;
  try {
    const AudioCtx =
      window.AudioContext ||
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).webkitAudioContext;
    if (!AudioCtx) return null;

    if (!_ctx) _ctx = new AudioCtx();
    return _ctx;
  } catch {
    return null;
  }
}

/**
 * Call this once on any early user interaction (button tap, etc.) to ensure
 * the AudioContext is running before the first notification fires.
 * Safe to call multiple times — no-ops if already running.
 */
export function primeAudioContext() {
  _primed = true;
  try {
    const ctx = getAudioContext();
    if (ctx && ctx.state === "suspended") {
      ctx.resume();
    }
  } catch {
    // ignore
  }
}

// ── Internal tone player ──────────────────────────────────────────────────────

function playTones(tones: ToneConfig[]) {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    // Resume in case the context was suspended (mobile)
    const scheduleNotes = () => {
      const now = ctx.currentTime;

      tones.forEach(({ frequency, duration, offset, type, volume }) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.type = type;
        osc.frequency.setValueAtTime(frequency, now + offset);

        // Envelope: silent → attack → hold → fade out
        gain.gain.setValueAtTime(0, now + offset);
        gain.gain.linearRampToValueAtTime(volume, now + offset + 0.01);
        gain.gain.setValueAtTime(volume, now + offset + duration - 0.04);
        gain.gain.linearRampToValueAtTime(0, now + offset + duration);

        osc.start(now + offset);
        osc.stop(now + offset + duration);
      });
    };

    if (ctx.state === "suspended") {
      ctx
        .resume()
        .then(scheduleNotes)
        .catch(() => {});
    } else {
      scheduleNotes();
    }
  } catch {
    // Silently ignore
  }
}

function vibrate(pattern: number[]) {
  if (!_primed) return; // Block vibrate until after the first user gesture
  try {
    navigator.vibrate?.(pattern);
  } catch {
    // Not supported
  }
}

// ── Public sound functions ────────────────────────────────────────────────────

/**
 * Two quick ascending pings — a new order has arrived.
 */
export function playNewOrderSound() {
  playTones([
    { frequency: 784, duration: 0.15, offset: 0, type: "sine", volume: 0.4 },
    { frequency: 988, duration: 0.18, offset: 0.18, type: "sine", volume: 0.4 },
  ]);
  vibrate([100, 50, 100]);
}

/**
 * Three soft notes, up and back down (a different shape and timbre from the new-order pings): a customer
 * or table is asking the owner something.
 */
export function playRequestSound() {
  playTones([
    { frequency: 523, duration: 0.14, offset: 0, type: "triangle", volume: 0.45 },
    { frequency: 698, duration: 0.14, offset: 0.17, type: "triangle", volume: 0.45 },
    { frequency: 523, duration: 0.2, offset: 0.34, type: "triangle", volume: 0.45 },
  ]);
  vibrate([60, 40, 60, 40, 120]);
}

/**
 * Two low, round notes, the second held longer (unlike the order pings and the request notes): a table is
 * asking for its bill.
 */
export function playBillSound() {
  playTones([
    { frequency: 392, duration: 0.2, offset: 0, type: "sine", volume: 0.45 },
    { frequency: 523, duration: 0.4, offset: 0.24, type: "sine", volume: 0.45 },
  ]);
  vibrate([200, 60, 200]);
}

/**
 * Single bright ping — an item is ready for pickup.
 */
export function playItemReadySound() {
  playTones([
    { frequency: 1047, duration: 0.22, offset: 0, type: "sine", volume: 0.35 },
  ]);
  vibrate([150]);
}

/**
 * Three quick rising pings — payment has been received.
 */
export function playPaymentSound() {
  playTones([
    { frequency: 523, duration: 0.1, offset: 0, type: "sine", volume: 0.35 },
    { frequency: 659, duration: 0.1, offset: 0.13, type: "sine", volume: 0.35 },
    { frequency: 784, duration: 0.2, offset: 0.26, type: "sine", volume: 0.38 },
  ]);
  vibrate([80, 40, 80, 40, 80]);
}
