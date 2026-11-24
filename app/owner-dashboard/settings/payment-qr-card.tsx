"use client";

import { useRef, useState, useTransition } from "react";
import { QrCode, Trash2, Upload } from "lucide-react";
import jsQR from "jsqr";
import { Button } from "@/components/ui/shadcn-button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SettingsSection } from "./settings-section";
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
  const [confirmRemove, setConfirmRemove] = useState(false);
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
      setConfirmRemove(false);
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
      icon={<QrCode className="h-5 w-5" />}
      title="Payment QR"
      description="Upload your bank QR (mBOB, DK, BNB, BDB). Guests scan it with the bill amount already filled in."
    >
      {shown ? (
        <div className="rounded-md border p-3 text-sm">
          <p className="font-medium">{shown.merchant.merchantName || "Unnamed account"}</p>
          {shown.merchant.city && (
            <p className="text-xs text-muted-foreground">{shown.merchant.city}</p>
          )}
          <p className="text-xs mt-1 text-muted-foreground">
            {pending ? "Check this is your account, then save." : "Currently in use"}
          </p>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          No payment QR yet. Payments are recorded with a journal number only.
        </p>
      )}

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        aria-label="Payment QR image"
        tabIndex={-1}
        className="hidden"
        onChange={(e) => onFile(e.target.files?.[0])}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => fileRef.current?.click()}
          disabled={isPending}
        >
          <Upload className="h-4 w-4 mr-2" />
          {saved || pending ? "Replace payment QR" : "Upload payment QR"}
        </Button>
        {pending && (
          <>
            <Button type="button" onClick={() => save(pending.payload)} disabled={isPending}>
              {isPending ? "Saving..." : "Save payment QR"}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setPending(null)} disabled={isPending}>
              Cancel
            </Button>
          </>
        )}
        {saved && !pending && (
          <Button type="button" variant="ghost" onClick={() => setConfirmRemove(true)} disabled={isPending}>
            <Trash2 className="h-4 w-4 mr-2" />
            Remove payment QR
          </Button>
        )}
      </div>

      <ConfirmDialog
        open={confirmRemove}
        title="Remove the payment QR?"
        description="Guests will no longer see a QR with the bill amount filled in. Payments will be recorded with a journal number only. You can upload it again at any time."
        confirmLabel="Remove QR"
        destructive
        isPending={isPending}
        onConfirm={() => save(null)}
        onCancel={() => setConfirmRemove(false)}
      />
    </SettingsSection>
  );
}
