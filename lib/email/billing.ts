// lib/email/billing.ts
// The billing e-mails (docs/plans/subscription-plans.md, section 11). The words are worked out from where the subscription stands
// at the moment of sending, never from when the e-mail was queued: one that is no longer true (paid since, cancelled since, the
// restaurant suspended) gives null and is not sent. Pure, but for sendBillingMail.
import { sendEmail } from "@/lib/email/service";
import { standingOf, type RestaurantBilling } from "@/lib/plans/billing-read";
import { COMPANY } from "@/lib/plans/company";
import { addDays, type Day } from "@/lib/plans/days";
import { billingNotice } from "@/lib/plans/notice";
import { choiceText, dayText, daysText, nu } from "@/lib/plans/words";

/** A row of `billing_notices`: what the e-mail is about. */
export interface QueuedNotice {
  kind: string;
  paidUntil: Day | null;
  invoiceId: string | null;
  paymentId: string | null;
}

export interface BillingMail {
  /** us: our own support address. */
  to: "owner" | "us";
  subject: string;
  lines: string[];
  button: { label: string; path: string };
}

const howToPay = (): string[] => [
  "How to pay: transfer the amount and give the invoice number as the payment reference.",
  ...COMPANY.bankAccounts.map((account) => `${account.bank}: ${account.accountName}, ${account.accountNumber}`),
];

export function billingMail(notice: QueuedNotice, billing: RestaurantBilling, enforced: boolean): BillingMail | null {
  const { restaurant, summary, next, invoices, businessId } = billing;

  if (notice.kind === "change_requested") {
    const starts = summary.coming ? `It starts on ${dayText(summary.coming.from)}.` : "That is what they already have, so nothing changes.";
    return {
      to: "us",
      subject: `${restaurant.name} chose ${choiceText(next)} for the next renewal`,
      lines: [`${restaurant.name} chose ${choiceText(next)} for the next renewal.`, starts],
      button: { label: "Open their billing", path: `/super-admin-dashboard/billing/${businessId}` },
    };
  }
  if (restaurant.suspended) return null;
  const toOwner = (subject: string, lines: string[]): BillingMail => ({ to: "owner", subject, lines, button: { label: "Open Billing", path: "/owner-dashboard/billing" } });

  if (notice.kind === "invoice_issued") {
    const invoice = invoices.find((one) => one.id === notice.invoiceId);
    if (!invoice?.quote?.ok) return null;
    const what = invoice.description ?? `${choiceText(invoice)}, ${daysText(invoice.covers_from, invoice.covers_to)}`;
    return toOwner(`Invoice ${invoice.number}: ${nu(invoice.total)}`, [
      `Your invoice ${invoice.number} is ready. It is for: ${what}.`,
      `Please pay ${nu(invoice.total)} by ${dayText(invoice.due_on)}.`,
      ...howToPay(),
    ]);
  }

  if (notice.kind === "payment_received") {
    const invoice = invoices.find((one) => one.payment?.id === notice.paymentId);
    if (!invoice?.payment) return null;
    const lines = [`Thank you. We received ${nu(invoice.payment.amount)} for invoice ${invoice.number}.`];
    if (invoice.kind !== "correction" && summary.paidUntil !== null) {
      lines.push(`Your plan is ${choiceText(summary)}. It is paid until ${dayText(summary.paidUntil)}.`);
      if (summary.coming?.paid) lines.push(`${choiceText(summary.coming)} starts on ${dayText(summary.coming.from)}.`);
    }
    return toOwner(`We received your payment of ${nu(invoice.payment.amount)}`, lines);
  }

  // The reminders. Each is about the paid days that ended, or will end, on one day: with other paid days it is no longer true.
  if (summary.paidUntil === null || summary.paidUntil !== notice.paidUntil) return null;
  const standing = standingOf(billing);
  const now = billingNotice(standing, enforced);
  if (now === null) return null;
  const { renewal } = standing;
  const pay = renewal ? `Pay invoice ${renewal.number} (${nu(renewal.total)})` : "Pay your plan";
  const subject = now.text.split(". ")[0].replace(/\.$/, "");

  if (notice.kind === "due_soon" && renewal && (now.kind === "due_soon" || now.kind === "trial")) {
    return toOwner(subject, [now.text, `${pay} by ${dayText(summary.paidUntil)} to keep using Toh Zawa Sho.`, ...howToPay()]);
  }
  if (notice.kind === "plan_ended" && enforced && now.kind === "grace" && summary.lastDayOfAccess !== null) {
    // A date and not "within 7 days": an e-mail may be read days later.
    return toOwner(subject, [now.text, `${pay} by ${dayText(summary.lastDayOfAccess)}. Without it, access stops on ${dayText(addDays(summary.lastDayOfAccess, 1))}.`, ...howToPay()]);
  }
  if (notice.kind === "access_stopped" && enforced && now.kind === "ended") {
    return toOwner("Your access to Toh Zawa Sho has stopped", [now.text, `${pay} to reopen.`, ...howToPay()]);
  }
  return null;
}

const escapeHtml = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** The e-mail as HTML and as plain text. Names and descriptions come from people's own input, so everything is escaped. */
export function renderBillingMail({ subject, lines, button }: BillingMail, siteUrl: string): { subject: string; html: string; text: string } {
  const link = `${siteUrl.replace(/\/+$/, "")}${button.path}`;
  const html = `<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;font-family:'Segoe UI',Tahoma,Geneva,Verdana,sans-serif;background-color:#f8fafc;">
  <div style="max-width:600px;margin:0 auto;padding:20px;">
    <div style="background:white;padding:36px 30px;border-radius:12px;border:1px solid #e2e8f0;">
      <h2 style="color:#1f2937;margin:0 0 16px 0;font-size:22px;">${escapeHtml(subject)}</h2>
${lines.map((line) => `      <p style="color:#374151;line-height:1.6;margin:0 0 14px 0;font-size:16px;">${escapeHtml(line)}</p>`).join("\n")}
      <p style="margin:24px 0 0 0;">
        <a href="${escapeHtml(link)}" style="background:#1f2937;color:white;padding:14px 28px;text-decoration:none;border-radius:8px;font-weight:600;font-size:16px;display:inline-block;">${escapeHtml(button.label)}</a>
      </p>
    </div>
    <p style="color:#6b7280;font-size:14px;text-align:center;margin:16px 0 0 0;">${escapeHtml(COMPANY.name)}</p>
  </div>
</body>
</html>`;
  return { subject, html, text: `${lines.join("\n\n")}\n\n${button.label}: ${link}\n\n${COMPANY.name}` };
}

export async function sendBillingMail(to: string, mail: BillingMail): Promise<{ success: boolean; error?: string }> {
  const siteUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (!siteUrl) return { success: false, error: "NEXT_PUBLIC_APP_URL is not set, so the button would lead nowhere" };
  return sendEmail({ to, ...renderBillingMail(mail, siteUrl) });
}
