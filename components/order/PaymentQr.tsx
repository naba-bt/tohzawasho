"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { STATIC_NQR_PAYLOAD } from "@/lib/constants/payment-qr";
import { buildDynamicQr } from "@/lib/utils/nqr";

export default function PaymentQr({ amount }: { amount: number }) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSrc(null);
    if (!(amount > 0)) return;
    QRCode.toDataURL(buildDynamicQr(STATIC_NQR_PAYLOAD, amount), {
      errorCorrectionLevel: "M",
      margin: 1,
      width: 240,
    })
      .then((url) => !cancelled && setSrc(url))
      .catch(() => !cancelled && setSrc(null));
    return () => {
      cancelled = true;
    };
  }, [amount]);

  if (!src) return null;

  return (
    <div className="flex flex-col items-center gap-1 rounded-md border p-3">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt={`Pay Nu. ${amount.toFixed(2)}`} width={200} height={200} />
      <p className="text-xs text-gray-500">
        Scan to pay Nu. {amount.toFixed(2)}
      </p>
    </div>
  );
}
