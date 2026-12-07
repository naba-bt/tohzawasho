// The two server switches of the billing work (issue #151, #156). Read on every call, like BAR_ROLE_ENABLED: on only
// when the variable is exactly "true", set in the server's app/.env, and a restart changes it. Both are OFF by default.
//
// Turn a flow on only after every running app instance understands its records (receipts, history and reports read
// grouped payments and snapshots since #156). Off blocks only NEW checkouts of that kind: looking up or abandoning a
// request, receipts, history, reports and group edits keep working. The checkout work (#157 to #159) enforces them in
// the server's quote and confirm steps, not only in the screens (lib/orders/payment.ts, combined-payment.ts).

/** New combined payments (several tables paid at once). */
export const combinedBillingEnabled = (): boolean => process.env.COMBINED_BILLING_ENABLED === "true";

/**
 * Takeaway orders (issue: takeaway, parts 1 to 3). OFF by default: while it is off nobody can place a takeaway or change the
 * packaging list, so merging the backend changes nothing anyone sees. Turn it on together with the screens. Off blocks only NEW
 * takeaways and list changes: reading, paying, handing over or cancelling a takeaway that already exists keeps working.
 */
export const takeawayEnabled = (): boolean => process.env.TAKEAWAY_ENABLED === "true";

/** New discounted checkouts. A combined payment WITH a discount needs both switches. */
export const checkoutDiscountsEnabled = (): boolean => process.env.CHECKOUT_DISCOUNTS_ENABLED === "true";

/**
 * The business day closed by hand from the Revenue card (docs/plans/business-day-close.md). OFF by default: while it is off nobody can
 * close a day, so merging the code changes nothing anyone sees. Off blocks only NEW closes: reading the days and reopening the latest
 * one keep working.
 */
export const dayCloseEnabled = (): boolean => process.env.DAY_CLOSE_ENABLED === "true";
