// lib/validations/billing.ts
// What the Billing pages send: the platform's (lib/actions/billing/actions.ts) and the restaurant's own
// (lib/actions/subscription/actions.ts). The messages are read by the person filling it in.
import { z } from "zod";
import { addDays } from "@/lib/plans/days";
import { PERIODS, PLANS } from "@/lib/plans/prices";
import { BANK_OPTIONS } from "@/lib/types/order";
import { zonedDayKey } from "@/lib/utils/timezone";

/** How a restaurant pays us: the same list as subscription_payments.method (migration 066). */
export const PAYMENT_METHODS = ["Bank transfer", ...BANK_OPTIONS.filter((bank) => bank !== "Cash"), "Cash"] as const;

const isDay = (value: string): boolean => {
  try {
    return addDays(value, 0) === value;
  } catch {
    return false;
  }
};
const day = (what: string) => z.string({ required_error: what }).refine(isDay, what);
const id = (what: string) => z.string().uuid(what);
const text = (max: number, what: string) => z.string().trim().min(1, what).max(max, `Please use at most ${max} characters`);
const money = (what: string) =>
  z
    .number({ required_error: what, invalid_type_error: what })
    .positive(what)
    .max(10_000_000, "That amount is too large")
    .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, "Use at most two decimals");

/** The invoice as the dialog showed it: the server issues exactly that one, or none (lib/plans/billing.ts). */
const LOOK_AGAIN = "Look at the invoice again";
const shown = z.object(
  { plan: z.enum(PLANS), period: z.enum(PERIODS), covers_from: day(LOOK_AGAIN), covers_to: day(LOOK_AGAIN), total: money(LOOK_AGAIN) },
  { required_error: LOOK_AGAIN },
);

const businessId = id("Choose a restaurant");
const invoiceId = id("Choose an invoice");
const reason = text(300, "Say why, so it can be understood later");

const payment = z
  .object({
    paidOn: day("Choose the day it was paid").refine((value) => value <= zonedDayKey(new Date()), "The day it was paid cannot be in the future"),
    method: z.enum(PAYMENT_METHODS as unknown as [string, ...string[]], { message: "Choose how it was paid" }),
    journalNumber: z.string().trim().max(60, "Please use at most 60 characters").nullable().transform((value) => value || null),
    amount: money("Enter the amount received"),
    note: z.string().trim().max(300, "Please use at most 300 characters").nullable().transform((value) => value || null),
  })
  .refine((value) => value.method === "Cash" || value.journalNumber !== null, { message: "Enter the journal number", path: ["journalNumber"] });

export const renewalInput = z.object({ businessId, shown });
export const choiceInput = z.object({ businessId, plan: z.enum(PLANS), period: z.enum(PERIODS) });
export const upgradeInput = z.object({ businessId, newPeriod: z.enum(PERIODS).nullable(), shown });
export const correctionInput = z.object({ businessId, amount: money("Enter the amount"), description: text(200, "Say what the invoice is for") });
export const voidInput = z.object({ invoiceId, reason });
export const paymentInput = z.object({ invoiceId, payment });
export const reissueInput = z.object({
  invoiceId,
  shown,
  payment: payment.nullable(),
  /** Null: today's price. */
  honourOldPrice: text(300, "Say why the old price is kept").nullable(),
});
export const reversePaymentInput = z.object({ paymentId: id("Choose a payment"), reason });
export const endDateInput = z.object({
  businessId,
  paidUntil: day("Choose the new end date").refine((value) => value < "2100-01-01", "Choose an earlier day"),
  reason,
  received: z.object({ invoiceId, payment }).nullable(),
});
export const reverseEndDateInput = z.object({ extensionId: id("Choose a change"), reason });

// A restaurant's own page. Which restaurant is never sent: it is the one of whoever is signed in.
export const myUpgradeInput = z.object({ shown });
export const myChoiceInput = z.object({ plan: z.enum(PLANS), period: z.enum(PERIODS) });

/** What a form sends: before the checks above have cleaned it up. */
export type PaymentFields = z.input<typeof payment>;
