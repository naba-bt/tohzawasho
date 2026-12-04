// What the guest agreed to at Send (audit F06, issue #121). The phone sends the unit price of each row and the tax and
// service rates it showed; the server compares them with what the send is billed at, under the order's lock, and
// refuses the whole send when anything differs. Every price is compared, not just the total, because one change can
// offset another. A page from before this sends nothing to compare and is not held to it.
//
// The comparison is made against the SAME values the send bills (sendRound passes the prices of the lines it is about to
// place), never against a second read of the menu: a price that moved between two reads must not be consented to at one
// value and billed at another.

import { ratesFor, type Rates } from "@/lib/sessions/rates";
import type { Db } from "@/lib/sessions/service";

export type ReviewedRow = { id: string; unitPrice?: number | null };
export type PriceChange = { rowId: string; was: number; now: number };
export type QuoteChange = { changes: PriceChange[]; ratesChanged: boolean };

const cents = (value: number) => Math.round(value * 100);
const same = (a: number, b: number) => cents(a) === cents(b);

/**
 * What differs between the quote the guest reviewed and what the send is billed at; null when it is the same.
 * `prices`: the unit price of each row as it is about to be billed. A row with no price there (a dish that is gone) is
 * left to the caller's own "unavailable" answer. `ratesNow` is compared only when the guest sent the rates they saw.
 */
export function quoteDifference(input: {
  reviewed: ReviewedRow[];
  prices: Map<string, number>;
  reviewedRates?: Rates | null;
  ratesNow?: Rates | null;
}): QuoteChange | null {
  const changes: PriceChange[] = [];
  for (const row of input.reviewed) {
    if (typeof row.unitPrice !== "number") continue;
    const now = input.prices.get(row.id);
    if (now !== undefined && !same(now, row.unitPrice)) changes.push({ rowId: row.id, was: row.unitPrice, now });
  }
  const ratesChanged =
    !!input.reviewedRates && !!input.ratesNow && (!same(input.ratesNow.gst, input.reviewedRates.gst) || !same(input.ratesNow.service, input.reviewedRates.service));
  return changes.length > 0 || ratesChanged ? { changes, ratesChanged } : null;
}

/** The menu's price of each row's dish now (one read; used where no lines are being billed, the first order). */
export async function currentPrices(db: Db, rows: Array<{ id: string; menu_item_id: string; size_id: string }>): Promise<Map<string, number>> {
  const prices = new Map<string, number>();
  for (const row of rows) {
    const { rows: found } = await db.query<{ price: number }>(
      `SELECT price::float8 AS price FROM public.menu_item_sizes WHERE id = $1 AND item_id = $2`,
      [row.size_id, row.menu_item_id],
    );
    if (found[0]) prices.set(row.id, found[0].price);
  }
  return prices;
}

/** Prices and rates read now, for a send that bills nothing yet (the first order waits for the owner). */
export async function quoteChange(
  db: Db,
  input: {
    businessId: string;
    // the group's bill (groupBill), or null for a group with none yet: the rates the send is quoted at
    orderId: string | null;
    rows: Array<{ id: string; menu_item_id: string; size_id: string }>;
    reviewed: ReviewedRow[];
    reviewedRates?: Rates | null;
  },
): Promise<QuoteChange | null> {
  const prices = await currentPrices(db, input.rows);
  const ratesNow = input.reviewedRates ? await ratesFor(db, input.businessId, input.orderId) : null;
  return quoteDifference({ reviewed: input.reviewed, prices, reviewedRates: input.reviewedRates, ratesNow });
}
