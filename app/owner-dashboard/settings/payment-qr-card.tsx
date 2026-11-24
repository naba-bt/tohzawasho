"use client";

import { useRef, useState, useTransition } from "react";
import { QrCode, Trash2, Upload } from "lucide-react";
import jsQR from "jsqr";
import { Button } from "@/components/ui/shadcn-button";
import { EmptyNote, SettingsSection, StatusPill } from "./settings-ui";
import {
  updatePaymentQr,
  type PaymentQrSettings,
} from "@/lib/actions/settings/actions";
import { parseMerchantNqr, type StaticNqrInfo } from "@/lib/utils/nqr";
import toast from "react-hot-toast";

const MAX_SIDE = 1400;

/** Reads the text of the QR in an image file, or null when none can be found. */
async function decodeQrImage(file: File): Promise<string | null> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  // Large photos decode better when shrunk; small screenshots when kept as is.
  const scales = [Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height)), 0.5];
  for (const scale of scales) {
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const result = jsQR(data, width, height, { inversionAttempts: "attemptBoth" });
    if (result?.data) return result.data;
  }
  return null;
}

export default function PaymentQrCard({
  initial,
}: {
  initial: PaymentQrSettings | null;
}) {
  const [saved, setSaved] = useState(initial);
  const [pending, setPending] = useState<{
    payload: string;
    merchant: StaticNqrInfo;
  } | null>(null);
  const [isPending, startTransition] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const payload = await decodeQrImage(file);
      if (!payload) {
        toast.error("No QR code found. Upload a clear, uncropped QR image.");
        return;
      }
      setPending({ payload, merchant: parseMerchantNqr(payload) });
    } catch (e) {
      setPending(null);
      toast.error(e instanceof Error ? e.message : "Could not read that image");
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const save = (payload: string | null) => {
    startTransition(async () => {
      const result = await updatePaymentQr(payload);
      if (result.success) {
        setSaved(result.data ?? null);
        setPending(null);
        toast.success(payload ? "Payment QR saved" : "Payment QR removed");
      } else {
        toast.error(result.error ?? "Failed to save payment QR");
      }
    });
  };

  const shown = pending ?? saved;

  return (
    <SettingsSection
      icon={QrCode}
      title="Payment QR"
      description="Upload your bank QR (mBOB, DK, BNB, BDB…). Guests scan it with the bill amount already filled in."
      footer={
        <>
          {saved && !pending ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => save(null)}
              disabled={isPending}
              className="-ml-2 text-muted-foreground hover:text-destructive max-sm:h-10"
            >
              <Trash2 className="mr-2 h-4 w-4" />
              Remove
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">
              {pending ? "Check this is your account, then save." : "Upload a clear, uncropped image of the QR."}
            </p>
          )}
          <div className="flex items-center gap-2">
            {pending && (
              <Button type="button" variant="ghost" size="sm" className="max-sm:h-10" onClick={() => setPending(null)} disabled={isPending}>
                Cancel
              </Button>
            )}
            <Button
              type="button"
              variant={pending || saved ? "outline" : "default"}
              size="sm"
              className="max-sm:h-10"
              onClick={() => fileRef.current?.click()}
              disabled={isPending}
            >
              <Upload className="mr-2 h-4 w-4" />
              {saved || pending ? "Replace QR" : "Upload QR"}
            </Button>
            {pending && (
              <Button type="button" size="sm" className="max-sm:h-10" onClick={() => save(pending.payload)} disabled={isPending}>
                {isPending ? "Saving..." : "Save QR"}
              </Button>
            )}
          </div>
        </>
      }
    >
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => onFile(e.target.files?.[0])}
      />

      {shown ? (
        <div className="flex items-center gap-4">
          <span className="grid size-14 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary-ink">
            <QrCode className="size-7" strokeWidth={1.5} aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{shown.merchant.merchantName || "Unnamed account"}</p>
            {shown.merchant.city && <p className="truncate text-sm text-muted-foreground">{shown.merchant.city}</p>}
          </div>
          <StatusPill tone={pending ? "warn" : "good"}>{pending ? "Not saved yet" : "In use"}</StatusPill>
        </div>
      ) : (
        <EmptyNote icon={QrCode} title="No payment QR yet">
          Until you add one, payments are recorded with a journal number only.
        </EmptyNote>
      )}
    </SettingsSection>
  );
}
