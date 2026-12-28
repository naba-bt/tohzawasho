"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { Percent } from "lucide-react";
import { SettingsSkeleton, settingsShell } from "./settings-skeleton";
import { Button } from "@/components/ui/shadcn-button";
import { Input } from "@/components/ui/input";
import {
  getTaxSettings,
  updateTaxSettings,
  type TaxSettings,
} from "@/lib/actions/settings/actions";
import RoleGrantsPanel from "@/components/permissions/RoleGrantsPanel";
import PaymentQrCard from "./payment-qr-card";
import SeparateBarCard from "./separate-bar-card";
import CustomerOrderingCard from "./customer-ordering-card";
import WaiterCallCard from "./waiter-call-card";
import { SaveState, SectionError, SettingsGroup, SettingsSection } from "./settings-ui";
import type { PaymentQrSettings } from "@/lib/actions/settings/actions";
import toast from "react-hot-toast";
import { PageHeader } from "@/components/owner-nav/page-header";
import { GST_NUMBER_MAX_LENGTH, normalizeGstNumber } from "@/lib/billing/gst-number";

const schema = z.object({
  gst_rate: z
    .string()
    .min(1, "Required")
    .refine((v) => !isNaN(Number(v)) && Number(v) >= 0 && Number(v) <= 100, {
      message: "Must be between 0 and 100",
    }),
  service_charge_rate: z
    .string()
    .min(1, "Required")
    .refine((v) => !isNaN(Number(v)) && Number(v) >= 0 && Number(v) <= 100, {
      message: "Must be between 0 and 100",
    }),
  // Optional: blank means no GST No on the bill. The same rule as the server's (lib/billing/gst-number.ts).
  gst_number: z.string().superRefine((value, ctx) => {
    const result = normalizeGstNumber(value);
    if (!result.ok) ctx.addIssue({ code: "custom", message: result.error });
  }),
});

type FormData = z.infer<typeof schema>;

/** A rate field with a % on its right edge. */
function RateField({
  id,
  label,
  hint,
  error,
  inputProps,
}: {
  id: string;
  label: string;
  hint: string;
  error?: string;
  inputProps: React.ComponentProps<"input">;
}) {
  return (
    <div>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <div className="relative mt-1.5">
        <Input
          id={id}
          type="number"
          inputMode="decimal"
          step="0.1"
          min="0"
          max="100"
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-hint`}
          className={`h-11 pr-9 text-base tabular-nums ${
            error
              ? "border-destructive focus-visible:ring-destructive"
              : "focus-visible:border-primary focus-visible:ring-primary"
          }`}
          {...inputProps}
        />
        <span aria-hidden className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-muted-foreground">
          %
        </span>
      </div>
      <p id={`${id}-hint`} className={`mt-1.5 text-sm ${error ? "text-destructive" : "text-muted-foreground"}`}>
        {error ?? hint}
      </p>
    </div>
  );
}

export default function SettingsClient({
  initialSettings,
  initialPaymentQr,
  canEditBilling = true,
  canDelegate = false,
  premium = true,
}: {
  /** Loaded on the server; null makes the page fetch them itself. */
  initialSettings: TaxSettings | null;
  initialPaymentQr: PaymentQrSettings | null;
  /** Tax rates and the payment QR are the owner's alone (finance-settings:manage); an admin does not see that section. */
  canEditBilling?: boolean;
  /** The owner may choose which extra permissions the roles below them hold (shown only while that is turned on). */
  canDelegate?: boolean;
  /** On Basic only the waiter call can be set: everything else belongs to orders, payments and staff. */
  premium?: boolean;
}) {
  const [isLoading, setIsLoading] = useState(initialSettings === null && canEditBilling);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isDirty },
  } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: {
      gst_rate: String(initialSettings?.gst_rate ?? 0),
      service_charge_rate: String(initialSettings?.service_charge_rate ?? 0),
      gst_number: initialSettings?.gst_number ?? "",
    },
  });

  const loadSettings = useCallback(async () => {
    try {
      setError(null);
      const result = await getTaxSettings();
      if (result.success && result.data) {
        reset({
          gst_rate: String(result.data.gst_rate),
          service_charge_rate: String(result.data.service_charge_rate),
          gst_number: result.data.gst_number ?? "",
        });
      } else {
        setError(result.error ?? "Failed to load settings");
      }
    } catch {
      setError("Failed to load settings");
    } finally {
      setIsLoading(false);
    }
  }, [reset]);

  // The server already supplied the rates, so only fetch when it did not.
  const hasInitialData = useRef(initialSettings !== null || !canEditBilling);
  useEffect(() => {
    if (hasInitialData.current) {
      hasInitialData.current = false;
      return;
    }
    loadSettings();
  }, [loadSettings]);

  const onSubmit = (data: FormData) => {
    startTransition(async () => {
      const result = await updateTaxSettings({
        gst_rate: Number(data.gst_rate),
        service_charge_rate: Number(data.service_charge_rate),
        gst_number: data.gst_number,
      });

      if (result.success) {
        toast.success("Tax settings saved");
        // The field shows what was saved (spaces tidied), and the form is clean again.
        const saved = normalizeGstNumber(data.gst_number);
        reset({ ...data, gst_number: saved.ok ? (saved.value ?? "") : data.gst_number });
      } else {
        toast.error(result.error ?? "Failed to save settings");
      }
    });
  };

  // The same edges as the other owner pages (see settingsShell); the title column beside the controls grows with the
  // screen (see SettingsSection).
  const shell = settingsShell;

  if (isLoading) return <SettingsSkeleton />;

  if (error) {
    return (
      <div className={shell}>
        <SectionError message={error} onRetry={loadSettings} />
      </div>
    );
  }

  return (
    <div className={shell}>
      {/* The shared header: the title rises in letter by letter, and the alerts bell sits on its right. */}
      <PageHeader title="Settings" description={premium ? "How your restaurant charges, serves and takes orders." : "How your restaurant serves its guests."} />

      <div className="mt-6 space-y-10">
        {canEditBilling && (
        <SettingsGroup label="Checkout" index={1}>
          <SettingsSection
            icon={Percent}
            title="Tax and charges"
            description="These rates are filled in when you place an order, and you can still change them on any single order."
            footer={
              <>
                <SaveState dirty={isDirty} />
                <Button type="submit" form="tax-form" size="sm" className="max-sm:h-10" disabled={isPending || !isDirty}>
                  {isPending ? "Saving..." : "Save changes"}
                </Button>
              </>
            }
          >
            <form id="tax-form" onSubmit={handleSubmit(onSubmit)} noValidate>
              <div className="grid gap-5 sm:grid-cols-2">
                <RateField
                  id="gst_rate"
                  label="GST"
                  hint="Tax on the subtotal"
                  error={errors.gst_rate?.message}
                  inputProps={register("gst_rate")}
                />
                <RateField
                  id="service_charge_rate"
                  label="Service charge"
                  hint="Added to the subtotal"
                  error={errors.service_charge_rate?.message}
                  inputProps={register("service_charge_rate")}
                />
                <div className="sm:col-span-2">
                  <label htmlFor="gst_number" className="text-sm font-medium">
                    GST No
                  </label>
                  <Input
                    id="gst_number"
                    type="text"
                    autoComplete="off"
                    maxLength={GST_NUMBER_MAX_LENGTH}
                    placeholder="Your GST registration number"
                    aria-invalid={errors.gst_number ? true : undefined}
                    aria-describedby="gst_number-hint"
                    className={`mt-1.5 h-11 text-base ${
                      errors.gst_number
                        ? "border-destructive focus-visible:ring-destructive"
                        : "focus-visible:border-primary focus-visible:ring-primary"
                    }`}
                    {...register("gst_number")}
                  />
                  <p id="gst_number-hint" className={`mt-1.5 text-sm ${errors.gst_number ? "text-destructive" : "text-muted-foreground"}`}>
                    {errors.gst_number?.message ?? "Printed on the bill. Leave it empty to print nothing."}
                  </p>
                </div>
              </div>
            </form>
          </SettingsSection>

          <PaymentQrCard initial={initialPaymentQr} />
        </SettingsGroup>
        )}

        {premium && (
          <SettingsGroup label="Kitchen" index={canEditBilling ? 2 : 1}>
            <SeparateBarCard />
          </SettingsGroup>
        )}

        <SettingsGroup label={premium ? "Ordering" : "Tables"} index={canEditBilling ? 3 : 2}>
          {premium && <CustomerOrderingCard />}
          <WaiterCallCard premium={premium} />
        </SettingsGroup>

        {canDelegate && (
          <SettingsGroup label="Team" index={canEditBilling ? 4 : 3}>
            <RoleGrantsPanel scope="restaurant" />
          </SettingsGroup>
        )}
      </div>
    </div>
  );
}
