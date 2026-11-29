"use client";

// "Get a notification even when this screen is closed" (plan 10, phase 8b), as a hook: the bell's panel shows it in one
// row (plan "staff notifications", D6, D7). The states: off, on (with a test), blocked by the browser, or - on an
// iPhone - add the app to the Home Screen first, because iPhones deliver push to nothing else. When the server has no
// push keys, or the person is not someone who can be notified (a waiter, for now), it is "hidden".
//
// Push is the backup: the screen's own sound and repeating alarm stay the main channel (plan 10).

import { useCallback, useEffect, useState } from "react";
import {
  getPushConfig,
  isPushSubscribed,
  removePushSubscription,
  savePushSubscription,
  sendPushTest,
} from "@/lib/actions/push/actions";
import { needsHomeScreen, pushSupported, registerStaffWorker, urlBase64ToBytes } from "@/lib/push/client";

export type PushState = "checking" | "hidden" | "needs-home-screen" | "blocked" | "off" | "on";

export function usePushSwitch() {
  const [state, setState] = useState<PushState>("checking");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const check = useCallback(async () => {
    try {
      const config = await getPushConfig();
      if (!config.success || !config.enabled) return setState("hidden");
      if (needsHomeScreen()) return setState("needs-home-screen");
      if (!pushSupported()) return setState("hidden");
      if (Notification.permission === "denied") return setState("blocked");
      // The worker is registered as soon as a staff screen opens, so it is already up when a push arrives.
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

  return { state, busy, message, turnOn, turnOff, test };
}
