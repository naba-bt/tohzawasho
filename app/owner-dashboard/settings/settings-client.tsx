"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { Percent } from "lucide-react";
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
}: {
  /** Loaded on the server; null makes the page fetch them itself. */
  initialSettings: TaxSettings | null;
  initialPaymentQr: PaymentQrSettings | null;
  /** Tax rates and the payment QR are the owner's alone (finance-settings:manage); an admin does not see that section. */
  canEditBilling?: boolean;
  /** The owner may choose which extra permissions the roles below them hold (shown only while that is turned on). */
  canDelegate?: boolean;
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
      });

      if (result.success) {
        toast.success("Tax settings saved");
        reset(data); // clear dirty state
      } else {
        toast.error(result.error ?? "Failed to save settings");
      }
    });
  };

  // Wide enough that a laptop or a monitor is filled: the page grows to 1440px (it was 896px), and the title column
  // beside the controls grows with the screen (see SettingsSection).
  const shell = "mx-auto w-full max-w-[90rem] px-5 py-6 sm:px-8 md:py-10 lg:px-12";

  if (isLoading) {
    return (
      <div className={shell} aria-busy="true" aria-label="Loading settings">
        <div className="h-9 w-40 animate-pulse rounded-lg bg-muted" />
        <div className="mt-2 h-4 w-72 max-w-full animate-pulse rounded bg-muted" />
        <div className="mt-10 grid gap-6 md:grid-cols-[14rem_minmax(0,1fr)] md:gap-10 lg:grid-cols-[16rem_minmax(0,1fr)] xl:grid-cols-[18rem_minmax(0,1fr)] xl:gap-14 2xl:grid-cols-[20rem_minmax(0,1fr)]">
          <div className="space-y-3">
            <div className="h-9 w-44 animate-pulse rounded-lg bg-muted" />
            <div className="h-16 animate-pulse rounded-lg bg-muted" />
          </div>
          <div className="h-64 animate-pulse rounded-2xl bg-muted" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className={shell}>
        <SectionError message={error} onRetry={loadSettings} />
      </div>
    );
  }

  return (
    <div className={shell}>
      <header className="animate-in fade-in-0 slide-in-from-bottom-2 duration-500 motion-reduce:animate-none">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Settings</h1>
        <p className="mt-1.5 text-sm text-muted-foreground sm:text-base">
          How your restaurant charges, serves and takes orders.
        </p>
      </header>

      <div className="mt-8 space-y-10">
        {canEditBilling && (
        <SettingsGroup label="Billing" index={1}>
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
              </div>
            </form>
          </SettingsSection>

          <PaymentQrCard initial={initialPaymentQr} />
        </SettingsGroup>
        )}

        <SettingsGroup label="Kitchen" index={canEditBilling ? 2 : 1}>
          <SeparateBarCard />
        </SettingsGroup>

        <SettingsGroup label="Ordering" index={canEditBilling ? 3 : 2}>
          <CustomerOrderingCard />
          <WaiterCallCard />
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
