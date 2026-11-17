// How long a ticket has been waiting, or has been ready, in words a busy kitchen reads at a glance.

import type { StationTicket } from "@/lib/orders/service";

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

// New and Preparing tickets count from their oldest line that is not ready yet, so a fresh round
// on an old order shows a fresh time. A Ready ticket counts from its newest ready line.
export function ticketAgeText(ticket: StationTicket, now: number): string {
  const open = ticket.lines.filter((l) => l.status !== "ready");
  if (open.length > 0) {
    return waitingText(open.map((l) => l.placed_at).reduce((a, b) => (a < b ? a : b)), now);
  }
  const readyTimes = ticket.lines.map((l) => l.ready_at).filter((t): t is string => t !== null);
  const since = readyTimes.length > 0 ? readyTimes.reduce((a, b) => (a > b ? a : b)) : ticket.lines[0]?.placed_at;
  return since ? readyText(since, now) : "";
}
