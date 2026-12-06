import { getReceiptData } from "@/lib/actions/payment/actions";
import { ReceiptData } from "@/lib/types/order";
import { APP_TIME_ZONE } from "@/lib/utils/timezone";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import ReceiptPrintControls from "./ReceiptPrintControls";
import styles from "./receipt.module.css";

export const metadata: Metadata = {
  title: "Receipt",
  robots: { index: false, follow: false },
};

interface ReceiptPageProps {
  params: Promise<{
    paymentId: string;
  }>;
  searchParams: Promise<{
    autoprint?: string;
    returnTo?: string;
  }>;
}

function formatCurrency(value: number) {
  return `Nu. ${Number(value || 0).toFixed(2)}`;
}

// This is a server component and Vercel runs in UTC, so the zone must be explicit.
function formatDateTime(iso: string) {
  return new Date(iso).toLocaleString("en-BT", {
    timeZone: APP_TIME_ZONE,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });
}

function makeReceiptNo(paymentId: string) {
  const compact = paymentId.replace(/-/g, "").toUpperCase();
  return `RCPT-${compact.slice(-8)}`;
}

function makeOrderRef(orderId: string) {
  const compact = orderId.replace(/-/g, "").toUpperCase();
  return `ORD-${compact.slice(-8)}`;
}

function ItemsTable({ items }: { items: ReceiptData["items"] }) {
  return (
    <table className={styles.itemsTable}>
      <colgroup>
        <col className={styles.itemCol} />
        <col className={styles.qtyCol} />
        <col className={styles.priceCol} />
        <col className={styles.totalCol} />
      </colgroup>
      <thead>
        <tr>
          <th className={styles.itemHeaderCol}>Item</th>
          <th className={styles.qtyHeaderCol}>Qty</th>
          <th className={styles.priceHeaderCol}>Price</th>
          <th className={styles.totalHeaderCol}>Total</th>
        </tr>
      </thead>
      <tbody>
        {items.map((item, index) => (
          <tr key={item.line_id ?? `${item.item_name}-${item.size_name}-${index}`}>
            <td>
              <div className={styles.itemName}>{item.item_name}</div>
              <div className={styles.itemSize}>{item.size_name}</div>
            </td>
            <td className={styles.qtyCol}>{item.quantity}</td>
            <td className={styles.priceCol}>{formatCurrency(item.unit_price)}</td>
            <td className={styles.totalCol}>{formatCurrency(item.subtotal)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// "GST (5%)", as always. Only the grand total of a combined payment whose tables have different rates has no single
// rate, and then says just "GST".
const chargeLabel = (name: string, rate: number, mixed = false) => (mixed && rate === 0 ? name : `${name} (${rate}%)`);

function paymentModeLabel(receipt: ReceiptData) {
  if (receipt.payment_mode !== "split_bill") return "Paid in full";
  switch (receipt.split_strategy) {
    case "by_item":
      return "Split by item";
    case "percentage":
      return "Split by percentage";
    default:
      return "Split equally";
  }
}

// Only allow same-origin dashboard paths. Rejects "//host" and "/\host",
// which browsers resolve to another origin (open redirect).
function normalizeReturnPath(path?: string) {
  const fallback = "/owner-dashboard/order";
  if (
    !path ||
    !path.startsWith("/owner-dashboard/") ||
    path.includes("\\") ||
    path.includes("//")
  ) {
    return fallback;
  }
  return path;
}

export default async function ReceiptPage({
  params,
  searchParams,
}: ReceiptPageProps) {
  const { paymentId } = await params;
  const { autoprint, returnTo } = await searchParams;

  const result = await getReceiptData(paymentId);
  if (!result.success || !result.receipt) {
    notFound();
  }

  const receipt = result.receipt;
  const shouldAutoPrint = autoprint === "1" || autoprint === "true";
  const returnPath = normalizeReturnPath(returnTo);

  return (
    <div className={styles.page}>
      <ReceiptPrintControls autoPrint={shouldAutoPrint} returnTo={returnPath} />

      <article className={styles.paper}>
        <h1 className={styles.restaurantName}>{receipt.restaurant.business_name}</h1>
        <p className={styles.restaurantMeta}>{receipt.restaurant.location}</p>
        {receipt.restaurant.phone_number && (
          <p className={styles.restaurantMeta}>Phone: {receipt.restaurant.phone_number}</p>
        )}
        {receipt.restaurant.gst_number && (
          <p className={styles.restaurantMeta}>GST No: {receipt.restaurant.gst_number}</p>
        )}

        <div className={styles.divider} />

        <div className={styles.metaGrid}>
          <span className={styles.metaLabel}>Date & Time</span>
          <span className={styles.metaValue}>{formatDateTime(receipt.paid_at)}</span>

          <span className={styles.metaLabel}>{receipt.group ? "Tables" : receipt.kind === "takeaway" ? "Order" : "Table"}</span>
          <span className={styles.metaValue}>
            {receipt.group || receipt.kind === "takeaway" ? receipt.table_number : `#${receipt.table_number}`}
          </span>

          <span className={styles.metaLabel}>Receipt No.</span>
          <span className={styles.metaValue}>
            {makeReceiptNo(receipt.group ? receipt.group.id : receipt.payment_id)}
          </span>

          {receipt.group ? (
            <>
              <span className={styles.metaLabel}>Payment</span>
              <span className={styles.metaValue}>Combined, {receipt.group.tables.length} tables</span>
            </>
          ) : (
            <>
              <span className={styles.metaLabel}>Order Ref</span>
              <span className={styles.metaValue}>{makeOrderRef(receipt.order_id)}</span>
            </>
          )}
        </div>

        <div className={styles.divider} />

        {receipt.group ? (
          receipt.group.tables.map((table) => (
            <section key={table.payment_id} className={styles.tableBlock}>
              <h2 className={styles.tableHeading}>Table #{table.table_number}</h2>
              <ItemsTable items={table.items} />
              <div className={styles.totals}>
                <div className={styles.totalRow}>
                  <span>Subtotal</span>
                  <span>{formatCurrency(table.subtotal)}</span>
                </div>
                {table.discount_amount > 0 && (
                  <div className={styles.totalRow}>
                    <span>Discount</span>
                    <span>-{formatCurrency(table.discount_amount)}</span>
                  </div>
                )}
                <div className={styles.totalRow}>
                  <span>{chargeLabel("GST", table.gst_rate)}</span>
                  <span>{table.gst_rate > 0 ? formatCurrency(table.gst_amount) : "—"}</span>
                </div>
                <div className={styles.totalRow}>
                  <span>{chargeLabel("Service Charge", table.service_charge_rate)}</span>
                  <span>{table.service_charge_rate > 0 ? formatCurrency(table.service_charge_amount) : "—"}</span>
                </div>
                <div className={`${styles.totalRow} ${styles.tableTotal}`}>
                  <span>Table #{table.table_number} total</span>
                  <span>{formatCurrency(table.total)}</span>
                </div>
              </div>
            </section>
          ))
        ) : (
          <ItemsTable items={receipt.items} />
        )}

        <div className={styles.divider} />

        <div className={styles.totals}>
          <div className={styles.totalRow}>
            <span>Subtotal</span>
            <span>{formatCurrency(receipt.subtotal)}</span>
          </div>
          {receipt.discount_amount > 0 && (
            <div className={styles.totalRow}>
              <span>Discount{receipt.discount_reason ? ` (${receipt.discount_reason})` : ""}</span>
              <span>-{formatCurrency(receipt.discount_amount)}</span>
            </div>
          )}
          <div className={styles.totalRow}>
            <span>{chargeLabel("GST", receipt.gst_rate, !!receipt.group)}</span>
            <span>
              {(receipt.group ? receipt.gst_amount > 0 : receipt.gst_rate > 0) ? formatCurrency(receipt.gst_amount) : "—"}
            </span>
          </div>
          <div className={styles.totalRow}>
            <span>{chargeLabel("Service Charge", receipt.service_charge_rate, !!receipt.group)}</span>
            <span>
              {(receipt.group ? receipt.service_charge_amount > 0 : receipt.service_charge_rate > 0)
                ? formatCurrency(receipt.service_charge_amount)
                : "—"}
            </span>
          </div>
          {(receipt.packaging_amount ?? 0) > 0 && (
            <div className={styles.totalRow}>
              <span>Packaging</span>
              <span>{formatCurrency(receipt.packaging_amount ?? 0)}</span>
            </div>
          )}
          {receipt.adjustment !== 0 && (
            <div className={styles.totalRow}>
              <span>Adjustment</span>
              <span>
                {receipt.adjustment < 0 ? "-" : ""}
                {formatCurrency(Math.abs(receipt.adjustment))}
              </span>
            </div>
          )}
          <div className={`${styles.totalRow} ${styles.grandTotal}`}>
            <span>Total</span>
            <span>{formatCurrency(receipt.total)}</span>
          </div>
        </div>

        {receipt.paid_by.length > 0 && (
          <>
            <div className={styles.divider} />
            <div className={styles.totals}>
              <div className={styles.paymentHeading}>
                Payment · {paymentModeLabel(receipt)}
              </div>
              {receipt.paid_by.map((line) => (
                <div key={line.person_index} className={styles.paymentLine}>
                  <div className={styles.totalRow}>
                    <span>
                      {receipt.paid_by.length > 1
                        ? `Person ${line.person_index} · ${line.bank_name}`
                        : line.bank_name}
                    </span>
                    <span>{formatCurrency(line.amount)}</span>
                  </div>
                  {line.journal_number && (
                    <div className={styles.paymentRef}>
                      Ref: {line.journal_number}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}

        <div className={styles.divider} />
        <p className={styles.footer}>Thank you for dining with us.</p>
      </article>
    </div>
  );
}
