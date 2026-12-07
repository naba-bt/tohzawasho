// How much of an order's money was paid in cash; the rest came through a bank app. Shared by the dashboard's Revenue card
// (lib/actions/analytics/actions.ts) and the business day's close (lib/day/service.ts), so the two always agree.
//
// A split bill can be paid with different methods, and then the payment's own method is empty, so the people on it say: their
// cash shares over their whole, applied to the money received (the share is proportional, so a table of a combined payment,
// whose row may list the whole group's payers, still gets its right part). A payment with no people listed (an older one) is
// all cash or all not cash by its own method.

export type CashSharePayment = {
  bank_name?: string | null;
  participants_json?: Array<{ bank_name?: string | null; amount?: number | string | null }> | null;
};

export function cashShare(payment: CashSharePayment | null, net: number): number {
  const people = Array.isArray(payment?.participants_json) ? payment.participants_json : [];
  const shares = people.map((p) => ({ cash: p.bank_name === "Cash", amount: Number(p.amount) || 0 }));
  const whole = shares.reduce((sum, s) => sum + s.amount, 0);
  if (whole > 0) return (net * shares.reduce((sum, s) => (s.cash ? sum + s.amount : sum), 0)) / whole;
  return payment?.bank_name === "Cash" ? net : 0;
}
