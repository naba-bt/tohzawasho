// How long a dish has been waiting, or has been ready, in words a busy kitchen reads at a glance.

export function formatElapsed(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
  }
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours === 0 ? `${days} d` : `${days} d ${restHours} h`;
}

export function waitingText(sinceIso: string, now: number): string {
  return `Waiting ${formatElapsed(now - new Date(sinceIso).getTime())}`;
}

export function readyText(sinceIso: string, now: number): string {
  const elapsed = formatElapsed(now - new Date(sinceIso).getTime());
  return elapsed === "just now" ? "Ready just now" : `Ready ${elapsed} ago`;
}
