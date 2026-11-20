"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { Save, Percent } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/shadcn-button";
import FloatingLabelInput from "@/components/floating-label-input";
import {
  getTaxSettings,
  updateTaxSettings,
  type TaxSettings,
} from "@/lib/actions/settings/actions";
import PaymentQrCard from "./payment-qr-card";
import SeparateBarCard from "./separate-bar-card";
import BatchWindowCard from "./batch-window-card";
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
      <div className="p-4 max-w-lg space-y-4">
        <div className="h-8 w-40 bg-muted animate-pulse rounded" />
        <div className="h-40 bg-muted animate-pulse rounded-xl" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-4 max-w-lg">
        <p className="text-destructive text-sm">{error}</p>
        <Button variant="outline" onClick={loadSettings} className="mt-2">
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="p-4 max-w-lg space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold">Settings</h1>
        <p className="text-muted-foreground text-sm">
          Configure tax rates applied to your restaurant orders
        </p>
        <Link href="/owner-dashboard/setup" className="mt-1 inline-block text-sm font-medium underline">
          New here? Set up in 3 steps
        </Link>
      </div>

      {/* Tax Settings Card */}
      <Card className="p-6">
        <div className="flex items-center gap-2 mb-4">
          <div className="h-9 w-9 rounded-lg bg-primary/10 flex items-center justify-center">
            <Percent className="h-5 w-5 text-primary" />
          </div>
          <div>
            <h2 className="font-semibold text-base">Tax & Charges</h2>
            <p className="text-xs text-muted-foreground">
              Rates are pre-filled when placing orders and can be adjusted per
              order
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <div className="space-y-1">
            <FloatingLabelInput
              label="GST Rate (%)"
              type="number"
              step="0.1"
              min="0"
              max="100"
              value={gstRateValue}
              error={errors.gst_rate?.message}
              {...register("gst_rate")}
            />
            <p className="text-xs text-muted-foreground px-1">
              Goods and Services Tax applied to the subtotal
            </p>
          </div>

          <div className="space-y-1">
            <FloatingLabelInput
              label="Service Charge Rate (%)"
              type="number"
              step="0.1"
              min="0"
              max="100"
              value={serviceChargeRateValue}
              error={errors.service_charge_rate?.message}
              {...register("service_charge_rate")}
            />
            <p className="text-xs text-muted-foreground px-1">
              Service charge applied to the subtotal
            </p>
          </div>

          <div className="pt-2">
            <Button
              type="submit"
              disabled={isPending || !isDirty}
              className="w-full"
            >
              <Save className="h-4 w-4 mr-2" />
              {isPending ? "Saving..." : "Save Settings"}
            </Button>
          </div>
        </form>
      </Card>

      <SeparateBarCard />
      <BatchWindowCard />
      <PracticeCard />
      <CustomerOrderingCard />

      <PaymentQrCard initial={initialPaymentQr} />
    </div>
  );
}
