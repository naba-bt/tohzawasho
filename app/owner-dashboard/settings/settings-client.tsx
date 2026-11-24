"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { Percent } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";
import { SaveRow, SettingsSection } from "./settings-section";
import FloatingLabelInput from "@/components/floating-label-input";
import {
  getTaxSettings,
  updateTaxSettings,
  type TaxSettings,
} from "@/lib/actions/settings/actions";
import PaymentQrCard from "./payment-qr-card";
import SeparateBarCard from "./separate-bar-card";
import PracticeCard from "./practice-card";
import CustomerOrderingCard from "./customer-ordering-card";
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

const SUBTITLE = "Tax, bar, practice mode, guest ordering and payment QR";

export default function SettingsClient({
  initialSettings,
  initialPaymentQr,
}: {
  /** Loaded on the server; null makes the page fetch them itself. */
  initialSettings: TaxSettings | null;
  initialPaymentQr: PaymentQrSettings | null;
}) {
  const [isLoading, setIsLoading] = useState(initialSettings === null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const {
    register,
    handleSubmit,
    reset,
    watch,
    formState: { errors, isDirty },
  } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: {
      gst_rate: String(initialSettings?.gst_rate ?? 0),
      service_charge_rate: String(initialSettings?.service_charge_rate ?? 0),
    },
  });

  const gstRateValue = watch("gst_rate");
  const serviceChargeRateValue = watch("service_charge_rate");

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
  const hasInitialData = useRef(initialSettings !== null);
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

  if (isLoading) {
    return (
      <PageShell>
        <div aria-busy="true" className="space-y-6">
          <PageHeader title="Settings" description={SUBTITLE} />
          <span className="sr-only">Loading settings</span>
          <div className="space-y-8">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="grid gap-5 lg:grid-cols-[minmax(0,17rem)_minmax(0,1fr)] lg:gap-12">
                <div className="space-y-2">
                  <Skeleton className="h-5 w-32" />
                  <Skeleton className="h-4 w-56 max-w-full" />
                </div>
                <Skeleton className="h-28 max-w-xl rounded-xl" />
              </div>
            ))}
          </div>
        </div>
      </PageShell>
    );
  }

  if (error) {
    return (
      <PageShell>
        <PageHeader title="Settings" description={SUBTITLE} />
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <p>{error}</p>
          <Button variant="outline" onClick={loadSettings} className="mt-3">
            Retry
          </Button>
        </div>
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader
        title="Settings"
        description={SUBTITLE}
        actions={
          <Link
            href="/owner-dashboard/setup"
            className="inline-flex min-h-11 items-center text-sm font-medium text-primary-ink underline underline-offset-4"
          >
            New here? Set up in 3 steps
          </Link>
        }
      />

      <div className="divide-y">
        <SettingsSection
          icon={<Percent className="h-5 w-5" />}
          title="Tax and charges"
          description="Rates are pre-filled when placing orders and can be adjusted per order."
        >
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-6 pt-3">
            <div className="space-y-1">
              <FloatingLabelInput
                label="GST rate (%)"
                type="number"
                step="0.1"
                min="0"
                max="100"
                value={gstRateValue}
                error={errors.gst_rate?.message}
                {...register("gst_rate")}
              />
              <p className="px-1 text-xs text-muted-foreground">
                Goods and Services Tax applied to the subtotal
              </p>
            </div>

            <div className="space-y-1">
              <FloatingLabelInput
                label="Service charge rate (%)"
                type="number"
                step="0.1"
                min="0"
                max="100"
                value={serviceChargeRateValue}
                error={errors.service_charge_rate?.message}
                {...register("service_charge_rate")}
              />
              <p className="px-1 text-xs text-muted-foreground">
                Service charge applied to the subtotal
              </p>
            </div>

            <SaveRow
              type="submit"
              dirty={isDirty}
              pending={isPending}
              label="Save tax settings"
            />
          </form>
        </SettingsSection>

        <SeparateBarCard />
        <PracticeCard />
        <CustomerOrderingCard />
        <PaymentQrCard initial={initialPaymentQr} />
      </div>
    </PageShell>
  );
}
