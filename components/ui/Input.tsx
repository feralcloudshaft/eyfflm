// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
import { forwardRef, type InputHTMLAttributes, type ReactNode } from "react";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string;
  hint?: string;
  endAdornment?: ReactNode;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, error, hint, endAdornment, className = "", id, required, "aria-describedby": ariaDescribedBy, ...rest },
  ref
) {
  const inputId = id ?? `input-${label.replace(/\s+/g, "-").toLowerCase()}`;
  const errorId = `${inputId}-error`;
  const hintId = `${inputId}-hint`;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={inputId} className="text-sm font-medium text-ink dark:text-ink-dark">
        {label}
        {required && <span aria-hidden="true" className="text-danger dark:text-danger-dark"> *</span>}
      </label>
      <div className="relative flex items-center">
        <input
          id={inputId}
          ref={ref}
          aria-invalid={error ? true : undefined}
          aria-describedby={[hint ? hintId : null, error ? errorId : null, ariaDescribedBy].filter(Boolean).join(" ") || undefined}
          required={required}
          aria-required={required || undefined}
          className={`nyx-input min-h-[var(--nyx-control-min-height)] w-full min-w-0 rounded-xl border bg-white px-3 dark:bg-blush-950 dark:text-ink-dark dark:placeholder:text-dim-dark/60 py-2 text-sm text-ink outline-none transition-colors placeholder:text-dim/60 focus:ring-2 focus:ring-blush-400 ${
            endAdornment ? "pe-16" : ""
          } ${error ? "border-danger dark:border-danger-dark" : "border-blush-200 dark:border-blush-800"} ${className}`}
          {...rest}
        />
        {endAdornment && (
          <div className="absolute inset-y-0 end-2 flex items-center">{endAdornment}</div>
        )}
      </div>
      {hint && <p id={hintId} className="text-xs text-dim dark:text-dim-dark">{hint}</p>}
      {error && (
        <p id={errorId} aria-live="polite" aria-atomic="true" className="break-words text-xs text-danger dark:text-danger-dark">
          <span aria-hidden="true">⚠ </span>
          <span className="sr-only">Error: </span>
          {error}
        </p>
      )}
    </div>
  );
});
