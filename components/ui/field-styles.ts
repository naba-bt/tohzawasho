// components/ui/field-styles.ts
// One look for the fields on the sign-in, sign-up and first-setup pages.
import { cn } from "@/lib/utils";

export const labelClass = "mb-2 block text-[0.9375rem] font-medium text-serve-strong";
export const hintClass = "mt-2 text-sm leading-relaxed text-serve";
export const errorClass = "mt-2 text-sm font-medium text-red-700";

export const controlClass = (error: unknown, className?: string) =>
  cn(
    "h-12 w-full rounded-xl border bg-white px-4 text-base text-serve-strong caret-copper-700 placeholder:text-[#6F6661] transition-colors",
    "focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-1",
    error ? "border-red-600" : "border-[#8C817B] hover:border-serve",
    className
  );
