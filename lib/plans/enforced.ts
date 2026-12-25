// lib/plans/enforced.ts
// The kill switch (docs/plans/subscription-plans.md, section 12.9). While it is off, which is the default, every restaurant is
// treated as Premium: nothing is refused, nobody is signed out, guests see what they always saw, and no subscription is even
// read. Set SUBSCRIPTIONS_ENFORCED=true on the server to turn the plans on; taking it away again is the way back.
//
// This is the only place that reads it. It is read each time, not once at the start, so a test can turn it on and off.
export const isEnforced = (): boolean => process.env.SUBSCRIPTIONS_ENFORCED === "true";
