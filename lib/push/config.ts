// Push settings (plan 14.4): the server's own VAPID key pair, which tells a push service who is sending, and a
// contact the push service can reach. Without a key pair push is simply off: nothing is sent, the screens'
// own bell and alarm carry on, and the opt-in button is not shown. deploy.sh makes the pair on the first
// deploy and keeps it in .env, so it never changes (a changed key would end every phone's subscription).

export type VapidConfig = { publicKey: string; privateKey: string; subject: string };

export function vapidConfig(env: Record<string, string | undefined> = process.env): VapidConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject: vapidSubject(env) };
}

// The subject must be a mailto: address or an https: address. An explicit setting wins; otherwise the
// public address of the site when it is https, otherwise the support address.
export function vapidSubject(env: Record<string, string | undefined>): string {
  const explicit = env.VAPID_SUBJECT?.trim();
  if (explicit && /^(mailto:|https:\/\/)/.test(explicit)) return explicit;
  const site = env.NEXT_PUBLIC_APP_URL?.trim();
  if (site?.startsWith("https://")) return site.replace(/\/$/, "");
  return `mailto:${env.SUPPORT_EMAIL?.trim() || "support@tohzawasho.com"}`;
}
