import { Check } from "lucide-react";

import { cn } from "@/lib/utils";

/** What a password needs: the same rules as the check on the server (lib/validations/auth). */
const RULES = [
  { name: "8 or more", met: (p: string) => p.length >= 8 },
  { name: "Capital", met: (p: string) => /[A-Z]/.test(p) },
  { name: "Small", met: (p: string) => /[a-z]/.test(p) },
  { name: "Number", met: (p: string) => /\d/.test(p) },
  { name: "Symbol", met: (p: string) => /[!@#$%^&*(),.?":{}|<>]/.test(p) },
];

/** The rules for a new password, each ticked off as it is typed. Give the field `describedBy` the same `id`. */
export default function PasswordStrengthIndicator({ password, id, className }: { password: string; id: string; className?: string }) {
  return (
    <ul id={id} aria-label="A password needs" className={cn("flex flex-wrap gap-x-3.5 gap-y-1.5", className)}>
      {RULES.map(({ name, met }) => {
        const done = met(password);
        return (
          <li
            key={name}
            className={cn(
              "flex items-center gap-1.5 text-[0.8125rem] leading-5 transition-colors duration-200",
              done ? "text-green-800" : "text-serve"
            )}
          >
            <span
              aria-hidden
              className={cn(
                "grid size-4 place-items-center rounded-full transition-colors duration-200",
                done ? "bg-green-700 text-white" : "bg-serve-strong/10 text-transparent"
              )}
            >
              <Check className="size-2.5" strokeWidth={3.5} />
            </span>
            {name}
            {done && <span className="sr-only">: done</span>}
          </li>
        );
      })}
    </ul>
  );
}
