// Plain words for the practice card (plan 9.5 rule 7: the same words the screens use).

const WORDS: Record<string, string> = {
  pending: "Waiting",
  preparing: "Being made",
  ready: "Ready to serve",
  served: "Served",
  cancelled: "Cancelled",
};

export const practiceStatusWords = (status: string) => WORDS[status] ?? status;

/** "done" once every line is ready (or served): the kitchen and bar have been through their part. The practice table is hidden
 *  from the Tables list, so serving it is not part of the practice. */
export function practiceProgress(practice: { active: boolean; lines: Array<{ status: string }> }): "none" | "running" | "done" {
  if (!practice.active) return "none";
  const live = practice.lines.filter((l) => l.status !== "cancelled");
  return live.length > 0 && live.every((l) => l.status === "ready" || l.status === "served") ? "done" : "running";
}
