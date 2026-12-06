// What one payment row is worth, for every report and receipt (billing 2/5, issue #156).
//
// A payment either HAS a snapshot (written by the new checkout: the discount, the GST and service-charge amounts and
// the net due, as they were worked out) or it does not (every payment before, and any a rollback to an older release
// writes). The choice is made per payment by whether the snapshot exists, never by date, and the two kinds are added
// together in one period. Nothing is backfilled or rewritten.
//
//   with a snapshot     net = the snapshot's net due (which the database holds equal to payments.total_amount);
//                       subtotal, discount, GST and service charge are the saved ones.
//   without a snapshot  net = payments.total_amount (the money received); no discount; GST and service charge are the
//                       order's stored subtotal times its stored rates, as the reports always worked them out.
//
// The net amount received is always payments.total_amount, one row per order. A combined payment is several rows
// that share a payment_group_id; the group's own totals are never added on top of its rows.

type Num = number | string | null | undefined;

/** The columns of a payment row these figures need. */
export type PaymentFiguresInput = {
  total_amount: Num;
  calc_policy_version?: Num;
  subtotal_before_discount?: Num;
  discount_amount?: Num;
  gst_amount?: Num;
  service_charge_amount?: Num;
  net_due?: Num;
  /** Packaging charged on a takeaway; NULL for every other payment. */
  packaging_amount?: Num;
};

/** The columns of the payment's order these figures need (its stored subtotal and rates). */
export type OrderFiguresInput = { subtotal: Num; gst_rate?: Num; service_charge_rate?: Num };

export type PaymentFigures = {
  /** Item sales of this order before any discount. */
  subtotal: number;
  /** The discount taken off this order (0 for a payment without one). */
  discount: number;
  gst: number;
  service_charge: number;
  /** Packaging on a takeaway (0 for a table, and for any payment without it). Part of `net`, outside GST and the service charge. */
  packaging: number;
  /** The money received for this order. */
  net: number;
  fromSnapshot: boolean;
};

const n = (value: Num): number => Number(value ?? 0);

/** True when the payment carries a snapshot (calc_policy_version is set whenever any snapshot field is). */
export const hasSnapshot = (payment: Pick<PaymentFiguresInput, "calc_policy_version">): boolean =>
  payment.calc_policy_version !== null && payment.calc_policy_version !== undefined;

export function paymentFigures(payment: PaymentFiguresInput, order: OrderFiguresInput): PaymentFigures {
  if (hasSnapshot(payment)) {
    return {
      subtotal: n(payment.subtotal_before_discount),
      discount: n(payment.discount_amount),
      gst: n(payment.gst_amount),
      service_charge: n(payment.service_charge_amount),
      packaging: n(payment.packaging_amount),
      net: n(payment.net_due),
      fromSnapshot: true,
    };
  }
  const subtotal = n(order.subtotal);
  return {
    subtotal,
    discount: 0,
    gst: subtotal * (n(order.gst_rate) / 100),
    service_charge: subtotal * (n(order.service_charge_rate) / 100),
    packaging: 0,
    net: n(payment.total_amount),
    fromSnapshot: false,
  };
}
