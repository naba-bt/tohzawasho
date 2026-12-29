import { FileCheck2, Upload, X } from "lucide-react";
import { useId, useRef } from "react";

import { errorClass, labelClass } from "@/components/ui/field-styles";
import { cn } from "@/lib/utils";

const size = (bytes: number) => {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
};

/**
 * One file, chosen or dropped. The browser's own file input lies over the whole box, unseen, so a click, a dropped file and the
 * keyboard all work the way the browser does them.
 */
export default function FileField({
  label,
  name,
  file,
  onChange,
  onRemove,
  hint,
  accept,
  error,
}: {
  label: string;
  name: string;
  file: File | null;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onRemove?: () => void;
  hint: string;
  accept?: string;
  error?: string | null;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="mb-6">
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      <div className="flex items-stretch gap-2">
        <div
          className={cn(
            "relative flex min-h-24 min-w-0 flex-1 items-center gap-4 rounded-xl border border-dashed bg-white p-4 transition-colors",
            "focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-1 hover:bg-copper-50",
            error ? "border-red-600" : "border-[#8C817B]",
            file && "border-solid"
          )}
        >
          <span className="grid size-11 shrink-0 place-items-center rounded-full bg-copper-100 text-copper-800">
            {file ? <FileCheck2 aria-hidden className="size-5" /> : <Upload aria-hidden className="size-5" />}
          </span>
          <span className="min-w-0 text-sm" id={`${id}-state`}>
            <span className="block truncate text-base font-medium text-serve-strong">
              {/* Nothing can be dropped on a phone. */}
              {file ? file.name : <>Choose a file<span className="max-sm:hidden"> or drop it here</span></>}
            </span>
            <span className="block text-serve">{file ? size(file.size) : hint}</span>
          </span>
          <input
            ref={input}
            id={id}
            type="file"
            name={name}
            accept={accept}
            onChange={onChange}
            aria-invalid={error ? true : undefined}
            aria-describedby={cn(`${id}-state`, error && `${id}-error`)}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </div>
        {file && onRemove && (
          <button
            type="button"
            onClick={() => {
              // The browser keeps the file it was given, and says nothing when the same one is chosen again.
              if (input.current) input.current.value = "";
              onRemove();
            }}
            aria-label={`Remove ${file.name}`}
            className="grid w-11 shrink-0 place-items-center rounded-full text-serve hover:bg-red-50 hover:text-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X aria-hidden className="size-5" />
          </button>
        )}
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className={errorClass}>
          {error}
        </p>
      )}
    </div>
  );
}
