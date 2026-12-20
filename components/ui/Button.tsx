// free signals: https://194-242-56-10.sslip.io/m/gh
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

/** Shared button built on the blush tokens. */
interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "danger" | "ghost";
  children: ReactNode;
}

const VARIANTS: Record<NonNullable<ButtonProps["variant"]>, string> = {
  primary:
    "bg-blush-600 text-white hover:bg-blush-700 disabled:bg-blush-200 disabled:text-dim dark:disabled:bg-blush-800 dark:disabled:text-dim-dark",
  secondary: "bg-blush-100 text-blush-700 hover:bg-blush-200 disabled:opacity-50 dark:bg-blush-800 dark:text-blush-300 dark:hover:bg-blush-700/40",
  danger: "bg-danger text-white hover:opacity-90 disabled:opacity-50",
  ghost: "bg-transparent text-dim hover:text-ink hover:bg-blush-100",
};

/**
 * Shared button. Keyboard focus gets the standard ring from the global
 * :focus-visible rule in app/globals.css (token --nyx-focus-ring), and
 * forced-colors mode uses the .nyx-button border rules there.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "primary", className = "", children, ...rest },
  ref
) {
  return (
    <button
      ref={ref}
      data-variant={variant}
      className={`nyx-button focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blush-400 focus-visible:ring-offset-2 rounded-xl px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed ${VARIANTS[variant]} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
});
