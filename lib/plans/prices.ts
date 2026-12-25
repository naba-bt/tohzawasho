// lib/plans/prices.ts
// The two plans and what they cost (docs/plans/subscription-plans.md, section 2), in Ngultrum, without GST (the company is not
// registered for it). The price is copied onto every invoice, so changing one here never changes an invoice already issued:
// a restaurant pays the new price from the next period it starts.

export const PLANS = ["basic", "premium"] as const;
export type Plan = (typeof PLANS)[number];

export const PERIODS = ["monthly", "yearly"] as const;
export type Period = (typeof PERIODS)[number];

export const PLAN_PRICES: Record<Plan, Record<Period, number>> = {
  basic: { monthly: 480, yearly: 4890 },
  premium: { monthly: 1480, yearly: 14960 },
};
