// lib/orders/line-delta.ts
// What an edit of an order's dishes changed, as the activity log words it (docs/plans/audit-logging.md, 5.2): the dishes that went up
// in quantity or came on, and the ones that went down or came off. Pure: it compares two lists of lines.
export interface DeltaLine {
  item_name: string;
  size_name: string | null;
  quantity: number;
  /** Packed to take away: the same dish to go is told apart in the record. */
  to_go?: boolean;
}

export interface LineDelta {
  added: string[];
  removed: string[];
}

const nameOf = (line: DeltaLine) =>
  `${line.size_name && line.size_name.trim() !== "" ? `${line.item_name} (${line.size_name})` : line.item_name}${line.to_go ? " (takeaway)" : ""}`;

function totals(lines: readonly DeltaLine[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of lines) out.set(nameOf(line), (out.get(nameOf(line)) ?? 0) + line.quantity);
  return out;
}

/** "2 × Momo (Large)" for each dish whose quantity rose (added) or fell (removed). Same dishes and quantities: both empty. */
export function lineDelta(before: readonly DeltaLine[], after: readonly DeltaLine[]): LineDelta {
  const was = totals(before);
  const now = totals(after);
  const added: string[] = [];
  const removed: string[] = [];
  for (const [name, qty] of now) {
    const diff = qty - (was.get(name) ?? 0);
    if (diff > 0) added.push(`${diff} × ${name}`);
  }
  for (const [name, qty] of was) {
    const diff = qty - (now.get(name) ?? 0);
    if (diff > 0) removed.push(`${diff} × ${name}`);
  }
  return { added, removed };
}
