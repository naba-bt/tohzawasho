"use client";

// "Get a notification when an order comes in, even when this screen is closed" (plan 10, phase 8b). One line on
// the staff screens: off, on (with a test button), blocked by the browser, or - on an iPhone - a reminder to add
// the app to the Home Screen first, because iPhones deliver push to nothing else. When the server has no push
// keys, or the person is not someone who can be notified (a waiter), it shows nothing at all.
//
// Push is the backup: the screen's own bell and repeating alarm stay the main channel (plan 10).

import { useCallback, useEffect, useState } from "react";
import {
  getPushConfig,
  isPushSubscribed,
  removePushSubscription,
  savePushSubscription,
  sendPushTest,
} from "@/lib/actions/push/actions";
import { needsHomeScreen, pushSupported, registerStaffWorker, urlBase64ToBytes } from "@/lib/push/client";

type State = "checking" | "hidden" | "needs-home-screen" | "blocked" | "off" | "on";

const box = "mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-white px-3 py-2 text-sm";
const button = "h-12 shrink-0 rounded-lg px-4 text-sm font-semibold disabled:opacity-40";

export default function PushToggle() {
  const [state, setState] = useState<State>("checking");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const check = useCallback(async () => {
    try {
      const config = await getPushConfig();
      if (!config.success || !config.enabled) return setState("hidden");
      if (needsHomeScreen()) return setState("needs-home-screen");
      if (!pushSupported()) return setState("hidden");
      if (Notification.permission === "denied") return setState("blocked");
      // The worker is registered as soon as the screen opens, so it is already up when a push arrives.
      await registerStaffWorker();
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (!subscription) return setState("off");
      // This browser is subscribed. If our server does not know it (another person signed in on it, or it was
      // forgotten), tell the server again for whoever is signed in now.
      const known = await isPushSubscribed(subscription.endpoint);
      if (known.success && !known.subscribed) {
        const saved = await savePushSubscription(subscription.toJSON());
        return setState(saved.success ? "on" : "off");
      }
      setState("on");
    } catch {
      setState("hidden");
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(check, 0);
    return () => clearTimeout(first);
  }, [check]);

  const turnOn = async () => {
    setBusy(true);
    setMessage(null);
    try {
      // First thing in the tap, so the browser sees it as the person's own choice.
      const permission = await Notification.requestPermission();
      if (permission !== "granted") return setState(permission === "denied" ? "blocked" : "off");
      const config = await getPushConfig();
      if (!config.success || !config.publicKey) return setMessage("Notifications are not set up on this server.");
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToBytes(config.publicKey),
      });
      const saved = await savePushSubscription(subscription.toJSON());
      if (!saved.success) {
        await subscription.unsubscribe();
        return setMessage(saved.error);
      }
      setState("on");
    } catch {
      setMessage("This browser could not turn notifications on.");
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await removePushSubscription(subscription.endpoint);
        await subscription.unsubscribe();
      }
      setState("off");
    } catch {
      setMessage("Could not turn notifications off. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    const result = await sendPushTest();
    setMessage(result.success ? "A test was sent. It should arrive in a moment." : result.error);
    setBusy(false);
  };

  if (state === "checking" || state === "hidden") return null;

  if (state === "needs-home-screen") {
    return (
      <p className={box}>
        To get notifications on an iPhone, add this app to the Home Screen first: tap Share, then Add to Home Screen.
        Then open it from there.
      </p>
    );
  }

  if (state === "blocked") {
    return (
      <p className={box}>
        Notifications are blocked in this browser. Allow them for this site in the browser&apos;s settings, then come back.
      </p>
    );
  }

  return (
    <div className={box}>
      <span>
        {state === "on"
          ? "Notifications are on. You will hear about new orders even when this screen is closed."
          : "Get a notification when an order comes in, even when this screen is closed."}
        {message && <span className="mt-1 block text-gray-600">{message}</span>}
      </span>
      <span className="flex gap-2">
        {state === "on" ? (
          <>
            <button disabled={busy} onClick={test} className={`${button} border`}>
              Send a test
            </button>
            <button disabled={busy} onClick={turnOff} className={`${button} border text-gray-700`}>
              Turn off
            </button>
          </>
        ) : (
          <button disabled={busy} onClick={turnOn} className={`${button} bg-primary-strong text-white active:bg-copper-800`}>
            Turn on notifications
          </button>
        )}
      </span>
    </div>
  );
}
