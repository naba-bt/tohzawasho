import { ArrowLeft, ArrowRight } from "lucide-react";

import { Button } from "@/components/ui/shadcn-button";
import { submitClass } from "./auth-styles";

/** The end of a step: back, once there is something to go back to, and on. */
export default function StepButtons({
  label,
  last,
  busy,
  onBack,
  disabled,
}: {
  label: string;
  /** The last step sends the form, so its button has no arrow. */
  last?: boolean;
  busy?: string | false;
  onBack?: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="mt-6 flex gap-3">
      {onBack && (
        <Button
          type="button"
          variant="outline"
          onClick={onBack}
          disabled={!!busy}
          aria-label="Back"
          className="size-12 shrink-0 rounded-full p-0 shadow-none md:size-12"
        >
          <ArrowLeft aria-hidden className="!size-5" />
        </Button>
      )}
      <Button type="submit" disabled={!!busy || disabled} className={submitClass}>
        {busy || label}
        {!last && !busy && <ArrowRight aria-hidden className="!size-5" />}
      </Button>
    </div>
  );
}
