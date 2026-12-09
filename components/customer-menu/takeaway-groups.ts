// components/customer-menu/takeaway-groups.ts
// How the Takeaway view sees the guest's dishes: one card per dish, made of every row of that dish (same dish, size and
// note), on both sides. The shared list can hold several rows of one dish on a side (a note edited until two rows match
// is deliberately left as two rows), so a move of N pieces is spread over the rows rather than aimed at one of them.
import type { PricedLine } from "./useOrderList";

export interface DishGroup {
  id: string;
  /** The rows eaten here and the rows to take away, in list order. */
  eat: PricedLine[];
  go: PricedLine[];
  /** The first row, to read name, size and price from. */
  line: PricedLine;
  qty: number;
  going: number;
}

export interface PieceMove {
  /** The row to move pieces out of. */
  key: string;
  toGo: boolean;
  pieces: number;
}

export function groupLines(lines: PricedLine[]): DishGroup[] {
  const groups = new Map<string, DishGroup>();
  for (const line of lines) {
    const id = `${line.itemId}::${line.size ?? ""}::${line.note ?? ""}`;
    const group = groups.get(id) ?? { id, eat: [], go: [], line, qty: 0, going: 0 };
    (line.toGo ? group.go : group.eat).push(line);
    group.qty += line.qty;
    if (line.toGo) group.going += line.qty;
    groups.set(id, group);
  }
  return [...groups.values()];
}

/**
 * The moves that leave `target` pieces of a dish to take away: more pieces go from the eat-here rows, fewer come back
 * from the take-away rows, each row giving at most what it holds. The target is kept between 0 and the dish's quantity.
 */
export function planMoves(group: DishGroup, target: number): PieceMove[] {
  const next = Math.max(0, Math.min(group.qty, Math.floor(target)));
  const toGo = next > group.going;
  let left = Math.abs(next - group.going);
  const moves: PieceMove[] = [];
  for (const row of toGo ? group.eat : group.go) {
    if (left === 0) break;
    const pieces = Math.min(left, row.qty);
    moves.push({ key: row.key, toGo, pieces });
    left -= pieces;
  }
  return moves;
}
