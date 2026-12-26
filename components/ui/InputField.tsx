import { Eye, EyeOff } from "lucide-react";
import { useId, useState } from "react";

import { controlClass, errorClass, hintClass, labelClass } from "@/components/ui/field-styles";

interface InputFieldProps {
  type: string;
  placeholder?: string;
  label: string;
  name: string;
  value?: string | number | readonly string[] | undefined;
  onChange?: (e: React.ChangeEvent<HTMLInputElement>) => void;
  className?: string;
  error?: string | string[] | null;
  /** A line of help under the field. */
  hint?: string;
  /** The id of a text elsewhere that explains the field. */
  describedBy?: string;
  /** What a browser or password manager may fill in here. */
  autoComplete?: string;
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
}

export default function InputField({
  type,
  placeholder,
  label,
  name,
  value,
  onChange,
  className = "",
  error,
  hint,
  describedBy,
  autoComplete,
  inputMode,
}: InputFieldProps) {
  const [showPassword, setShowPassword] = useState(false);
  const id = useId();
  const described = [hint && `${id}-hint`, describedBy, error && `${id}-error`].filter(Boolean).join(" ") || undefined;
  const isFile = type === "file";

  return (
    <div className={`mb-5 ${className}`}>
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={
            type === "password" ? (showPassword ? "text" : "password") : type
          }
          placeholder={!isFile ? placeholder : undefined}
          name={name}
          defaultValue={!isFile ? value || "" : undefined}
          onChange={onChange}
          autoComplete={autoComplete}
          inputMode={inputMode}
          aria-invalid={error ? true : undefined}
          aria-describedby={described}
          className={controlClass(error, type === "password" ? "pr-12" : undefined)}
        />
        {type === "password" && (
          <button
            type="button"
            onClick={() => setShowPassword(!showPassword)}
            aria-label={showPassword ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
            className="absolute right-0.5 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-full text-serve hover:text-serve-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {showPassword ? <EyeOff aria-hidden className="size-5" /> : <Eye aria-hidden className="size-5" />}
          </button>
        )}
      </div>
      {hint && (
        <p id={`${id}-hint`} className={hintClass}>
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className={errorClass}>
          {error}
        </p>
      )}
    </div>
  );
}
