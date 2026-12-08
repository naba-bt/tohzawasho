"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { buildDynamicQr } from "@/lib/utils/nqr";

export default function PaymentQr({
  payload,
  amount,
  compact,
}: {
  payload: string;
  amount: number;
  /** A smaller code beside the form fields, instead of a large one on its own. */
  compact?: boolean;
}) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSrc(null);
    if (!(amount > 0)) return;
    QRCode.toDataURL(buildDynamicQr(payload, amount), {
      errorCorrectionLevel: "M",
      margin: 1,
      width: 240,
    })
      .then((url) => !cancelled && setSrc(url))
      .catch(() => !cancelled && setSrc(null));
    return () => {
      cancelled = true;
    };
  }, [payload, amount]);

  if (!src) return null;

  return (
    <div className={`flex flex-col items-center gap-1 rounded-lg border ${compact ? "p-2" : "p-3"}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={`Pay Nu. ${amount.toFixed(2)}`}
        width={compact ? 150 : 200}
        height={compact ? 150 : 200}
      />
      <p className="text-xs text-gray-500">
        Scan to pay Nu. {amount.toFixed(2)}
      </p>
    </div>
  );
}
