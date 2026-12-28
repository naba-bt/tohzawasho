// app/invoice/[invoiceId]/page.tsx
// A subscription invoice on one A4 page, to print or save as a PDF (docs/plans/subscription-plans.md, 7.2). For the platform, and for
// the restaurant it was sent to. Paper is white whatever the screen, so the colours are fixed.
import { cache } from "react";
import type { Metadata } from "next";
import Image from "next/image";
import { notFound } from "next/navigation";
import { CompanyDetailsNotice } from "@/components/billing/CompanyDetailsNotice";
import { getSubscriptionInvoice } from "@/lib/actions/billing/actions";
import { getMyInvoice } from "@/lib/actions/subscription/actions";
import { getCurrentUserContext } from "@/lib/auth/business";
import { isPlatformRole } from "@/lib/auth/routing";
import { COMPANY } from "@/lib/plans/company";
import type { InvoiceToPrint } from "@/lib/plans/owner-read";
import { choiceText, dayText, daysText, nu } from "@/lib/plans/words";
import InvoiceControls from "./InvoiceControls";
import styles from "./invoice.module.css";

/** The invoice, and whether the platform is reading it. Null when it does not exist or is not theirs: the page never says which. */
const load = cache(async (invoiceId: string): Promise<{ invoice: InvoiceToPrint; forPlatform: boolean } | null> => {
  const forPlatform = isPlatformRole((await getCurrentUserContext())?.role);
  const result = await (forPlatform ? getSubscriptionInvoice(invoiceId) : getMyInvoice(invoiceId));
  return result.success ? { invoice: result.data, forPlatform } : null;
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  // The browser offers the page's title as the name of the PDF.
  const found = await load((await params).invoiceId);
  return { title: { absolute: found?.invoice.number ?? "Invoice" }, robots: { index: false, follow: false } };
}

interface Props {
  params: Promise<{ invoiceId: string }>;
}

const STAMP: Record<InvoiceToPrint["status"], string | null> = { unpaid: null, paid: "Paid", void: "Cancelled" };

export default async function InvoicePage({ params }: Props) {
  const found = await load((await params).invoiceId);
  if (!found) notFound();
  const { invoice, forPlatform } = found;
  const { restaurant, payment } = invoice;
  const stamp = STAMP[invoice.status];

  return (
    <main className={styles.page}>
      <div className="mx-auto mb-4 w-full max-w-[210mm] space-y-3 print:hidden">
        <InvoiceControls backTo={forPlatform ? `/super-admin-dashboard/billing/${invoice.businessId}` : "/owner-dashboard/billing"} />
        {forPlatform && <CompanyDetailsNotice />}
      </div>

      <article className={styles.paper}>
        <header className={styles.head}>
          <div className={styles.sender}>
            <Image src="/brand/tzs-logo-light.png" alt="" width={56} height={62} priority />
            <div>
              <p className={styles.company}>{COMPANY.name}</p>
              {COMPANY.address && <p className={styles.address}>{COMPANY.address}</p>}
              {COMPANY.tpn && <p>TPN {COMPANY.tpn}</p>}
            </div>
          </div>
          <div className={styles.title}>
            <h1>Invoice</h1>
            <p>{invoice.number}</p>
            {stamp && <p className={styles.stamp}>{stamp}</p>}
          </div>
        </header>

        <div className={styles.parties}>
          <section>
            <h2>Billed to</h2>
            <p className={styles.strong}>{restaurant.name}</p>
            {[restaurant.location, restaurant.phone, restaurant.email].filter(Boolean).map((line) => (
              <p key={line}>{line}</p>
            ))}
          </section>
          <dl className={styles.dates}>
            <dt>Issued</dt>
            <dd>{dayText(invoice.issued_on)}</dd>
            <dt>Due</dt>
            <dd>{dayText(invoice.due_on)}</dd>
          </dl>
        </div>

        <table className={styles.lines}>
          <thead>
            <tr>
              <th scope="col">Description</th>
              <th scope="col">Amount</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <Line invoice={invoice} />
              </td>
              <td>{nu(invoice.amount)}</td>
            </tr>
            {invoice.credit > 0 && (
              <tr>
                <td>Unused days of the Basic plan</td>
                <td>- {nu(invoice.credit)}</td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Total</th>
              <td>{nu(invoice.total)}</td>
            </tr>
          </tfoot>
        </table>

        {invoice.status === "unpaid" && COMPANY.bankAccounts.length > 0 && (
          <section className={styles.block}>
            <h2>How to pay</h2>
            {COMPANY.bankAccounts.map((account) => (
              <p key={account.accountNumber}>
                {account.bank}: {account.accountName}, account {account.accountNumber}
              </p>
            ))}
            <p>
              Please quote <span className={styles.strong}>{invoice.number}</span> as the reference.
            </p>
          </section>
        )}
        {payment && (
          <section className={styles.block}>
            <h2>Payment</h2>
            <p>
              Paid on {dayText(payment.paidOn)} by {payment.method}
              {payment.journalNumber && `, journal ${payment.journalNumber}`}.
            </p>
          </section>
        )}
        {invoice.status === "void" && (
          <section className={styles.block}>
            <h2>Cancelled</h2>
            <p>This invoice is not to be paid.</p>
          </section>
        )}

        {COMPANY.signatory && <p className={styles.signature}>{COMPANY.signatory}</p>}
      </article>
    </main>
  );
}

function Line({ invoice }: { invoice: InvoiceToPrint }) {
  if (invoice.kind === "correction") return <>{invoice.description}</>;
  return (
    <>
      <span className={styles.strong}>
        {invoice.kind === "upgrade" ? "Upgrade from Basic to Premium" : "Subscription"}: {choiceText(invoice)}
      </span>
      <br />
      {daysText(invoice.covers_from, invoice.covers_to)}
    </>
  );
}
