import { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** An error (read out at once by a screen reader) or good news, above the form. */
export default function AuthMessage({ tone, children }: { tone: "error" | "success"; children: ReactNode }) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "mb-6 rounded-lg border p-4 text-[0.9375rem] leading-relaxed",
        tone === "error" ? "border-red-300 bg-red-50 text-red-800" : "border-green-300 bg-green-50 text-green-900"
      )}
    >
      {children}
    </div>
  );
}
