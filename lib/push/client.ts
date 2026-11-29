// The browser's half of push (plan 10): is it possible here, register the worker, subscribe. Nothing in this file
// talks to our server; usePushSwitch (components/staff) does that through the push actions.

export const STAFF_SW_URL = "/staff/sw.js";
export const STAFF_SW_SCOPE = "/owner-dashboard/";

/** The browser has everything push needs. */
export function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

/** An iPhone or iPad. */
export function isIos(userAgent: string = typeof navigator === "undefined" ? "" : navigator.userAgent): boolean {
  return /iPad|iPhone|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && typeof document !== "undefined" && "ontouchend" in document);
}

/** Opened from the Home Screen, not from a browser tab. */
export function isInstalledApp(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(display-mode: standalone)").matches === true || (navigator as { standalone?: boolean }).standalone === true;
}

// iPhones only deliver push to an app that was added to the Home Screen (iOS 16.4 and later).
export const needsHomeScreen = () => isIos() && !isInstalledApp();

/** The public key as the bytes the browser wants (URL-safe base64 without padding in, bytes out). */
export function urlBase64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = value + "=".repeat((4 - (value.length % 4)) % 4);
  const raw = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

export const registerStaffWorker = () => navigator.serviceWorker.register(STAFF_SW_URL, { scope: STAFF_SW_SCOPE });
