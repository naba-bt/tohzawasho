"use client";
// components/billing/BillingDialogs.tsx
// The dialogs of a restaurant's Billing page. Each says what it will do before it is done, with the figures the server worked out
// (lib/plans/billing-read.ts) and sends them along; the server issues exactly that invoice, or refuses when it has changed since.
import { useId, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { CalendarCheck2, Repeat, type LucideIcon } from "lucide-react";
import toast from "react-hot-toast";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ResponsiveModal } from "@/components/ui/ResponsiveModal";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/shadcn-button";
import { Textarea } from "@/components/ui/textarea";
import {
  cancelInvoice,
  chooseNextPlan,
  issueCorrectionInvoice,
  issueRenewalInvoice,
  issueUpgradeInvoice,
  recordSubscriptionPayment,
  replaceInvoice,
  setEndDate,
  takeBackEndDate,
  takeBackPayment,
} from "@/lib/actions/billing/actions";
import { attempt } from "@/lib/client/stale-build";
import type { EndDateChangeView, InvoiceView, PaymentView, RestaurantBilling } from "@/lib/plans/billing-read";
import { addDays, type Day } from "@/lib/plans/days";
import type { InvoiceDraft, PlanChoice } from "@/lib/plans/invoicing";
import { PERIODS, PLAN_PRICES, PLANS } from "@/lib/plans/prices";
import { choiceText, dayText, daysText, nu, PERIOD_NAMES, PLAN_NAMES } from "@/lib/plans/words";
import { cn } from "@/lib/utils";
import { zonedDayKey } from "@/lib/utils/timezone";
import { PAYMENT_METHODS, type PaymentFields } from "@/lib/validations/billing";

type Saved<T> = { success: true; data: T } | { success: false; error: string };

/** The frame of every dialog here: the form, the error under it, and a button that cannot be pressed twice. */
function ActionDialog<T>({
  title,
  description,
  confirmLabel,
  destructive = false,
  save,
  done,
  onClose,
  children,
}: {
  title: string;
  description?: string;
  confirmLabel: string;
  destructive?: boolean;
  save: () => Promise<Saved<T>>;
  /** What to say once it is saved. */
  done: (data: T) => string;
  onClose: () => void;
  children?: ReactNode;
}) {
  const form = useId();
  const router = useRouter();
  const [saving, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    start(async () => {
      const result = await attempt(save);
      if (!result.ok) return setError("Could not reach the server. Reload the page to see whether this was saved before trying again.");
      if (!result.value.success) {
        setError(result.value.error);
        return router.refresh(); // somebody else may have changed it: the page behind the dialog shows how it is now
      }
      toast.success(done(result.value.data));
      onClose();
    });
  };

  return (
    <ResponsiveModal
      open
      onOpenChange={(open) => !open && onClose()}
      locked={saving}
      title={title}
      description={description}
      className="sm:max-w-lg"
      footer={
        <>
          <Button type="button" variant="outline" size="touch" onClick={onClose} disabled={saving}>
            Close
          </Button>
          <Button type="submit" form={form} size="touch" variant={destructive ? "destructive" : "default"} disabled={saving}>
            {saving ? "Saving…" : confirmLabel}
          </Button>
        </>
      }
    >
      <form id={form} onSubmit={submit} noValidate className="space-y-4">
        {children}
        {error && (
          <p role="alert" className="rounded-lg bg-status-late-soft px-3 py-2.5 text-sm text-status-late-ink">
            {error}
          </p>
        )}
      </form>
    </ResponsiveModal>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function ReasonField({ label = "Reason", placeholder, value, onChange }: { label?: string; placeholder?: string; value: string; onChange: (value: string) => void }) {
  return (
    <Field label={label}>
      {(id) => <Textarea id={id} data-autofocus rows={2} maxLength={300} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />}
    </Field>
  );
}

/** One of a few. Real radio buttons, so the keyboard and a screen reader treat them as one question. */
function Choices<V extends string>({ legend, value, onChange, options, columns = false }: {
  legend: string;
  value: V;
  onChange: (value: V) => void;
  options: Array<{ value: V; label: string; detail?: string }>;
  columns?: boolean;
}) {
  const name = useId();
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium">{legend}</legend>
      <div className={cn("grid gap-2", columns && "grid-cols-2")}>
        {options.map((option) => (
          <label
            key={option.value}
            className={cn(
              "flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border px-3.5 py-3 text-sm transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
              value === option.value ? "border-primary-strong bg-copper-50 ring-1 ring-primary-strong" : "hover:bg-muted",
            )}
          >
            <input type="radio" name={name} checked={value === option.value} onChange={() => onChange(option.value)} className="mt-0.5 size-4 shrink-0 accent-primary-strong" />
            <span className="min-w-0">
              <span className="block font-medium">{option.label}</span>
              {option.detail && <span className="block text-muted-foreground">{option.detail}</span>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The box with the figures of a dialog, always the first thing in it. */
const FIGURES = "rounded-xl bg-copper-50 px-4 py-3.5 text-sm";
const ROW = "flex items-baseline justify-between gap-4";

/** What will be invoiced, line by line, as it will stand on the invoice. */
function DraftLines({ draft }: { draft: InvoiceDraft }) {
  const difference = draft.kind === "upgrade" && draft.continues_period; // for days that are already paid as Basic
  return (
    <dl className={cn("space-y-1", FIGURES)}>
      <div className={ROW}>
        <dt className="font-medium">
          {difference ? "Difference between Basic and Premium" : choiceText(draft)}
          <span className="block font-normal text-muted-foreground">{daysText(draft.covers_from, draft.covers_to)}</span>
        </dt>
        <dd className="shrink-0 tabular-nums">{nu(draft.amount)}</dd>
      </div>
      {draft.credit > 0 && (
        <div className={ROW}>
          <dt>Unused Basic days</dt>
          <dd className="shrink-0 tabular-nums">- {nu(draft.credit)}</dd>
        </div>
      )}
      <div className={cn(ROW, "!mt-3 border-t border-copper-200 pt-2.5 font-semibold")}>
        <dt>Total</dt>
        <dd className="shrink-0 font-heading text-xl tabular-nums tracking-tight">{nu(draft.total)}</dd>
      </div>
    </dl>
  );
}

// --- money that arrived ------------------------------------------------------------------------------------------------

interface PaymentForm {
  paidOn: Day;
  method: string;
  journalNumber: string;
  amount: string;
  note: string;
}
const newPayment = (amount: number): PaymentForm => ({ paidOn: zonedDayKey(new Date()), method: "", journalNumber: "", amount: String(amount), note: "" });
const toSend = (form: PaymentForm): PaymentFields => ({
  paidOn: form.paidOn,
  method: form.method,
  journalNumber: form.method === "Cash" ? null : form.journalNumber,
  amount: Number(form.amount),
  note: form.note,
});

function PaymentInputs({ total, form, onChange }: { total: number; form: PaymentForm; onChange: (form: PaymentForm) => void }) {
  const set = (part: Partial<PaymentForm>) => onChange({ ...form, ...part });
  const tooMuch = Number(form.amount) - total;
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Amount received (Nu.)">
          {(id) => <Input id={id} inputMode="decimal" autoComplete="off" value={form.amount} onChange={(e) => set({ amount: e.target.value })} />}
        </Field>
        <Field label="Paid on">
          {(id) => <Input id={id} type="date" max={zonedDayKey(new Date())} value={form.paidOn} onChange={(e) => set({ paidOn: e.target.value })} />}
        </Field>
        <Field label="Paid by">
          {(id) => (
            <Select value={form.method} onValueChange={(method) => set({ method })}>
              <SelectTrigger id={id} className="h-11 text-base md:h-9 md:text-sm coarse:h-11">
                <SelectValue placeholder="Choose" />
              </SelectTrigger>
              <SelectContent>
                {PAYMENT_METHODS.map((method) => (
                  <SelectItem key={method} value={method}>
                    {method}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
        {form.method !== "Cash" && (
          <Field label="Journal number">
            {(id) => <Input id={id} autoComplete="off" maxLength={60} value={form.journalNumber} onChange={(e) => set({ journalNumber: e.target.value })} />}
          </Field>
        )}
      </div>
      {tooMuch > 0 && <p className="text-sm text-muted-foreground">{nu(tooMuch)} is too much. The invoice is paid in full, and the note will say it has to be returned.</p>}
      <Field label="Note (optional)">{(id) => <Input id={id} autoComplete="off" maxLength={300} value={form.note} onChange={(e) => set({ note: e.target.value })} />}</Field>
    </>
  );
}

/** "They have already paid", with the payment under it once it is ticked. `asked` is what the invoice they paid says. */
function AlreadyPaid({ label, asked, total, form, onChange }: { label: string; asked: number; total: number; form: PaymentForm | null; onChange: (form: PaymentForm | null) => void }) {
  const id = useId();
  return (
    <div className="space-y-4">
      <div className="flex min-h-11 items-center gap-2.5">
        <Checkbox id={id} checked={form !== null} onCheckedChange={(checked) => onChange(checked === true ? newPayment(asked) : null)} />
        <Label htmlFor={id} className="leading-snug">
          {label}
        </Label>
      </div>
      {form && <PaymentInputs total={total} form={form} onChange={onChange} />}
    </div>
  );
}

export function RecordPaymentDialog({ invoice, today, onClose }: { invoice: InvoiceView; today: Day; onClose: () => void }) {
  const [form, setForm] = useState(() => newPayment(invoice.total));
  const quote = invoice.quote?.ok ? invoice.quote : null;
  const missing = invoice.total - Number(form.amount);
  return (
    <ActionDialog
      title={`Record the payment of ${invoice.number}`}
      confirmLabel="Record payment"
      save={() => recordSubscriptionPayment({ invoiceId: invoice.id, payment: toSend(form) })}
      done={() => `${invoice.number} is paid`}
      onClose={onClose}
    >
      <div className={cn("space-y-1.5", FIGURES)}>
        <p className="font-heading text-2xl font-semibold tabular-nums tracking-tight">{nu(invoice.total)}</p>
        <Outcome icon={CalendarCheck2}>
          {quote?.paidUntil ? `The restaurant is then paid until ${dayText(quote.paidUntil)}.` : "This does not change the subscription."}
        </Outcome>
        {quote?.change && (
          <Outcome icon={Repeat}>
            {`It moves to ${choiceText(quote.change)} ${quote.change.from === today ? "at once" : `on ${dayText(quote.change.from)}`}.`}
          </Outcome>
        )}
      </div>
      <PaymentInputs total={invoice.total} form={form} onChange={setForm} />
      {missing > 0 && <p className="text-sm text-status-late-ink">Only the full amount can be recorded. {nu(missing)} is missing.</p>}
    </ActionDialog>
  );
}

function Outcome({ icon: Icon, children }: { icon: LucideIcon; children: string }) {
  return (
    <p className="flex gap-2">
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-primary-ink" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

export function ReplaceInvoiceDialog({ invoice, onClose }: { invoice: InvoiceView; onClose: () => void }) {
  const [form, setForm] = useState<PaymentForm | null>(null);
  const [keep, setKeep] = useState<"new" | "old">("new");
  const [reason, setReason] = useState("");
  const quote = invoice.quote;
  const draft = quote && !quote.ok ? quote.replacement : null;
  if (!quote || quote.ok || !draft) return null;

  const missing = form ? draft.total - Number(form.amount) : 0;
  // The old price can only be kept for the same thing, never an upgrade's price for a whole new period.
  const mayKeepOld = missing > 0 && invoice.total < draft.total && (invoice.kind === "upgrade") === (draft.kind === "upgrade");
  const keepsOld = mayKeepOld && keep === "old";
  return (
    <ActionDialog
      title={`Replace ${invoice.number}`}
      description={`${quote.problem}.`}
      confirmLabel={form ? "Replace and record" : "Replace"}
      save={() =>
        replaceInvoice({
          invoiceId: invoice.id,
          shown: keepsOld ? { ...draft, total: invoice.total } : draft,
          payment: form && toSend(form),
          honourOldPrice: keepsOld ? reason : null,
        })
      }
      done={(result) => (result.paid ? `${result.number} is paid` : `${result.number} is issued${result.missing > 0 ? `. ${nu(result.missing)} is missing` : ""}`)}
      onClose={onClose}
    >
      <p className="text-sm">
        {invoice.number} ({nu(invoice.total)}) is cancelled, and this takes its place:
      </p>
      <DraftLines draft={draft} />
      <AlreadyPaid label="They have already paid" asked={invoice.total} total={draft.total} form={form} onChange={setForm} />
      {missing > 0 && !mayKeepOld && <p className="text-sm text-status-late-ink">{openForTheRest(missing)}</p>}
      {mayKeepOld && (
        <Choices
          legend={`${nu(missing)} is missing`}
          value={keep}
          onChange={setKeep}
          options={[
            { value: "new", label: "Ask for the rest", detail: "The new invoice stays open until the full amount is there." },
            { value: "old", label: `Keep the old price of ${nu(invoice.total)}`, detail: "The new invoice is issued at that price and paid." },
          ]}
        />
      )}
      {keepsOld && <ReasonField label="Why the old price is kept" value={reason} onChange={setReason} />}
    </ActionDialog>
  );
}

const openForTheRest = (missing: number) => `${nu(missing)} is missing, so no payment is recorded: the new invoice stays open until the full amount is there.`;

// --- invoices ----------------------------------------------------------------------------------------------------------

export function IssueRenewalDialog({ businessId, draft, onClose }: { businessId: string; draft: InvoiceDraft; onClose: () => void }) {
  return (
    <ActionDialog
      title="Issue the renewal invoice"
      description={`Due on ${dayText(draft.due_on)}. Nothing changes for the restaurant until it is paid.`}
      confirmLabel="Issue invoice"
      save={() => issueRenewalInvoice({ businessId, shown: draft })}
      done={(result) => `${result.number} is issued`}
      onClose={onClose}
    >
      <DraftLines draft={draft} />
    </ActionDialog>
  );
}

export function UpgradeDialog({ businessId, offers, onClose }: { businessId: string; offers: RestaurantBilling["offers"]; onClose: () => void }) {
  const { upgrade, upgradeToNewPeriod } = offers;
  const [choice, setChoice] = useState<"rest" | "new">(upgrade ? "rest" : "new");
  const draft = choice === "new" ? upgradeToNewPeriod : upgrade;
  if (!draft) return null;
  const replacesRenewal = draft.kind === "renewal";
  return (
    <ActionDialog
      title="Upgrade to Premium"
      description={replacesRenewal ? "The paid days are over, so this is an invoice for a full period. Premium starts once it is paid." : "Premium starts once the invoice is paid."}
      confirmLabel="Issue invoice"
      save={() => issueUpgradeInvoice({ businessId, newPeriod: choice === "new" ? draft.period : null, shown: draft })}
      done={(result) => `${result.number} is issued`}
      onClose={onClose}
    >
      {upgrade && upgradeToNewPeriod && (
        <Choices
          legend="For which days"
          value={choice}
          onChange={setChoice}
          options={[
            { value: "rest", label: "The days already paid", detail: `To ${dayText(upgrade.covers_to)}: ${nu(upgrade.total)}` },
            {
              value: "new",
              label: `A new ${upgradeToNewPeriod.period === "yearly" ? "year" : "month"} from today`,
              detail: `To ${dayText(upgradeToNewPeriod.covers_to)}: ${nu(upgradeToNewPeriod.total)}`,
            },
          ]}
        />
      )}
      <DraftLines draft={draft} />
    </ActionDialog>
  );
}

export function OtherInvoiceDialog({ businessId, onClose }: { businessId: string; onClose: () => void }) {
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  return (
    <ActionDialog
      title="Other invoice"
      description="For something besides the subscription, or to correct an amount. Paying it does not change the plan or the end date."
      confirmLabel="Issue invoice"
      save={() => issueCorrectionInvoice({ businessId, amount: Number(amount), description })}
      done={(result) => `${result.number} is issued`}
      onClose={onClose}
    >
      <Field label="What it is for" hint="Printed on the invoice.">
        {(id) => <Input id={id} data-autofocus autoComplete="off" maxLength={200} value={description} onChange={(e) => setDescription(e.target.value)} />}
      </Field>
      <Field label="Amount (Nu.)">
        {(id) => <Input id={id} inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />}
      </Field>
    </ActionDialog>
  );
}

export function CancelInvoiceDialog({ invoice, onClose }: { invoice: InvoiceView; onClose: () => void }) {
  const [reason, setReason] = useState("");
  return (
    <ActionDialog
      title={`Cancel ${invoice.number}?`}
      description="It keeps its number and stays in the list, but can no longer be paid."
      confirmLabel="Cancel invoice"
      destructive
      save={() => cancelInvoice({ invoiceId: invoice.id, reason })}
      done={() => `${invoice.number} is cancelled`}
      onClose={onClose}
    >
      <ReasonField value={reason} onChange={setReason} />
    </ActionDialog>
  );
}

export function TakeBackPaymentDialog({ invoice, payment, onClose }: { invoice: InvoiceView; payment: PaymentView; onClose: () => void }) {
  const [reason, setReason] = useState("");
  return (
    <ActionDialog
      title={`Take back the payment of ${invoice.number}?`}
      description={
        invoice.kind === "correction"
          ? `The invoice is unpaid again. The subscription does not change.`
          : `The invoice is unpaid again, and the plan and end date go back to what they were before the ${nu(payment.amount)} was recorded. The restaurant may lose access.`
      }
      confirmLabel="Take back"
      destructive
      save={() => takeBackPayment({ paymentId: payment.id, reason })}
      done={() => `The payment of ${invoice.number} is taken back`}
      onClose={onClose}
    >
      <ReasonField placeholder="For example: recorded for the wrong restaurant" value={reason} onChange={setReason} />
    </ActionDialog>
  );
}

// --- the end date and the plan -----------------------------------------------------------------------------------------

export function NextPlanDialog({ billing, onClose }: { billing: RestaurantBilling; onClose: () => void }) {
  const [choice, setChoice] = useState<PlanChoice>(billing.next);
  return (
    <ActionDialog
      title="Plan of the next renewal"
      description="Costs nothing now and changes nothing before that day. An open renewal invoice is replaced."
      confirmLabel="Save"
      save={() => chooseNextPlan({ businessId: billing.businessId, ...choice })}
      done={() => `The next renewal is ${choiceText(choice)}`}
      onClose={onClose}
    >
      <Choices legend="Plan" columns value={choice.plan} onChange={(plan) => setChoice({ ...choice, plan })} options={PLANS.map((plan) => ({ value: plan, label: PLAN_NAMES[plan] }))} />
      <Choices
        legend="Paid"
        columns
        value={choice.period}
        onChange={(period) => setChoice({ ...choice, period })}
        options={PERIODS.map((period) => ({ value: period, label: PERIOD_NAMES[period], detail: nu(PLAN_PRICES[choice.plan][period]) }))}
      />
    </ActionDialog>
  );
}

export function EndDateDialog({ billing, onClose }: { billing: RestaurantBilling; onClose: () => void }) {
  const { summary, invoices, today } = billing;
  const [paidUntil, setPaidUntil] = useState<Day>(summary.paidUntil !== null && summary.paidUntil > today ? summary.paidUntil : "");
  const [reason, setReason] = useState("");
  const [form, setForm] = useState<PaymentForm | null>(null);
  const cancelled = invoices.filter((i) => i.status === "unpaid" && i.kind !== "correction");
  const renewal = cancelled.find((i) => i.kind !== "upgrade");
  const price = renewal ? PLAN_PRICES[renewal.plan][renewal.period] : 0;
  const missing = form ? price - Number(form.amount) : 0;
  const earliest = summary.coming?.paid && summary.coming.from > today ? summary.coming.from : today;
  return (
    <ActionDialog
      title={summary.paidUntil === null ? "Set the end date" : "Change the end date"}
      description="The last day the restaurant has paid for, or is given for free. Renewals carry on from it."
      confirmLabel="Save"
      save={() =>
        setEndDate({ businessId: billing.businessId, paidUntil, reason, received: renewal && form ? { invoiceId: renewal.id, payment: toSend(form) } : null })
      }
      done={(result) => (result.missing > 0 ? `The end date is changed. ${nu(result.missing)} is missing on the new invoice` : "The end date is changed")}
      onClose={onClose}
    >
      <Field label="Last paid day" hint={summary.paidUntil === null ? undefined : `Now ${dayText(summary.paidUntil)}.`}>
        {(id) => <Input id={id} type="date" min={earliest} max={addDays(today, 3650)} value={paidUntil} onChange={(e) => setPaidUntil(e.target.value)} />}
      </Field>
      <ReasonField placeholder="For example: days given back after a mistake of ours" value={reason} onChange={setReason} />
      {cancelled.length > 0 && (
        <p className="rounded-lg bg-status-pay-soft px-3 py-2.5 text-sm text-status-pay-ink">
          Made for the old end date, so cancelled: {cancelled.map((i) => `${i.number} (${nu(i.total)})`).join(", ")}.
        </p>
      )}
      {renewal && <AlreadyPaid label={`They have already paid ${renewal.number}: issue it again for the new days and record the payment`} asked={renewal.total} total={price} form={form} onChange={setForm} />}
      {missing > 0 && <p className="text-sm text-status-late-ink">{openForTheRest(missing)}</p>}
    </ActionDialog>
  );
}

export function TakeBackEndDateDialog({ change, onClose }: { change: EndDateChangeView; onClose: () => void }) {
  const [reason, setReason] = useState("");
  return (
    <ActionDialog
      title="Take back this change?"
      description={
        change.previousPaidUntil >= "2099-12-31"
          ? "The restaurant has no end date again. Open renewal and upgrade invoices are cancelled."
          : `The last paid day goes back to ${dayText(change.previousPaidUntil)}. Open renewal and upgrade invoices are cancelled, and the restaurant may lose access.`
      }
      confirmLabel="Take back"
      destructive
      save={() => takeBackEndDate({ extensionId: change.id, reason })}
      done={() => "The change is taken back"}
      onClose={onClose}
    >
      <ReasonField value={reason} onChange={setReason} />
    </ActionDialog>
  );
}
