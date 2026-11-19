// Plain words for the practice card (plan 9.5 rule 7: the same words the screens use).

const WORDS: Record<string, string> = {
  pending: "Waiting",
  preparing: "Being made",
  ready: "Ready to serve",
  served: "Served",
  cancelled: "Cancelled",
};

export const practiceStatusWords = (status: string) => WORDS[status] ?? status;

/** "done" once every line has been served: the owner has been through the whole flow. */
export function practiceProgress(practice: { active: boolean; lines: Array<{ status: string }> }): "none" | "running" | "done" {
  if (!practice.active) return "none";
  const live = practice.lines.filter((l) => l.status !== "cancelled");
  return live.length > 0 && live.every((l) => l.status === "served") ? "done" : "running";
}
