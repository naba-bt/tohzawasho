// What the guest agreed to at Send (audit F06, issue #121). The phone sends the unit price of each row and the tax and
// service rates it showed; the server compares them with what the send would be billed at NOW, under the order's lock,
// and refuses the whole send when anything differs. Every price is compared, not just the total, because one change can
// offset another. A page from before this sends nothing to compare and is not held to it.

import { ratesFor, type Rates } from "@/lib/sessions/rates";
import type { Db } from "@/lib/sessions/service";

export type ReviewedRow = { id: string; unitPrice?: number | null };
export type PriceChange = { rowId: string; was: number; now: number };

const cents = (value: number) => Math.round(value * 100);
const same = (a: number, b: number) => cents(a) === cents(b);

export type QuoteChange = { changes: PriceChange[]; ratesChanged: boolean };

/** What differs between the quote the guest reviewed and the one the send would be billed at; null when it is the same. */
export async function quoteChange(
  db: Db,
  input: {
    businessId: string;
    tableId: string;
    rows: Array<{ id: string; menu_item_id: string; size_id: string }>;
    reviewed: ReviewedRow[];
    reviewedRates?: Rates | null;
  },
): Promise<QuoteChange | null> {
  const wanted = new Map(input.reviewed.filter((r) => typeof r.unitPrice === "number").map((r) => [r.id, r.unitPrice as number]));
  const changes: PriceChange[] = [];
  for (const row of input.rows) {
    const was = wanted.get(row.id);
    if (was === undefined) continue;
    const { rows } = await db.query<{ price: number }>(
      `SELECT price::float8 AS price FROM public.menu_item_sizes WHERE id = $1 AND item_id = $2`,
      [row.size_id, row.menu_item_id],
    );
    // A dish that is gone is named by the caller's own "unavailable" check, not here.
    if (rows[0] && !same(rows[0].price, was)) changes.push({ rowId: row.id, was, now: rows[0].price });
  }
  let ratesChanged = false;
  if (input.reviewedRates) {
    const now = await ratesFor(db, input.businessId, input.tableId);
    ratesChanged = !same(now.gst, input.reviewedRates.gst) || !same(now.service, input.reviewedRates.service);
  }
  return changes.length > 0 || ratesChanged ? { changes, ratesChanged } : null;
}
