// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
"use client";

import { useEffect, useRef, useState } from "react";

import {
  copyText,
  DEFAULT_CLIPBOARD_AUTO_CLEAR_MS,
  type CopyResult,
} from "../../lib/clipboard";
import { Button } from "./Button";

export interface CopyButtonProps {
  /** Public, non-secret value to copy. Secret-shaped values are refused. */
  value: string;
  label: string;
  copiedLabel?: string;
  ariaLabel?: string;
  variant?: "primary" | "secondary" | "danger" | "ghost";
  className?: string;
  /**
   * Best-effort auto-clear delay. Defaults to 60s; pass 0 to keep the value
   * until the user copies something else. Clearing only happens when the
   * clipboard still holds this value and the platform allows read-back.
   */
  autoClearMs?: number;
  /** Show selectable fallback text when copying fails. Default true. */
  showFallback?: boolean;
  fallbackLabel?: string;
  onResult?: (result: CopyResult) => void;
}

type CopyState = "idle" | "copied" | "failed" | "refused";

/**
 * The one copy affordance (issue #22). Writes only on click, announces the
 * outcome to screen readers, and degrades to manual selection when the
 * Clipboard API is unavailable or permission is denied.
 */
export function CopyButton({
  value,
  label,
  copiedLabel = "Copied!",
  ariaLabel,
  variant = "secondary",
  className = "",
  autoClearMs = DEFAULT_CLIPBOARD_AUTO_CLEAR_MS,
  showFallback = true,
  fallbackLabel,
  onResult,
}: CopyButtonProps) {
  const [state, setState] = useState<CopyState>("idle");
  const [announcement, setAnnouncement] = useState("");
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (resetTimer.current) clearTimeout(resetTimer.current);
    },
    []
  );

  const copy = async () => {
    const result = await copyText(value, { autoClearMs });
    onResult?.(result);
    if (resetTimer.current) clearTimeout(resetTimer.current);
    if (result.status === "copied") {
      setState("copied");
      setAnnouncement(`${label.replace(/^Copy\s+/i, "")} copied.`);
      resetTimer.current = setTimeout(() => setState("idle"), 2000);
    } else if (result.status === "refused-secret") {
      setState("refused");
      setAnnouncement("Secrets are never copied to the clipboard.");
    } else {
      setState("failed");
      setAnnouncement("Copy failed. Select the text shown and copy it manually.");
    }
  };

  return (
    <span className="inline-flex max-w-full flex-col items-start gap-1">
      <Button
        type="button"
        variant={variant}
        className={className}
        aria-label={ariaLabel}
        onClick={() => void copy()}
      >
        {state === "copied" ? copiedLabel : label}
      </Button>
      <span role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>
      {state === "refused" && (
        <span role="alert" className="text-xs text-danger dark:text-danger-dark">
          Secrets are never copied to the clipboard. Write it down instead.
        </span>
      )}
      {state === "failed" && showFallback && (
        <span className="block w-full min-w-56 max-w-full">
          <span className="mb-1 block text-xs text-dim dark:text-dim-dark">
            Copy failed — select and copy manually:
          </span>
          <textarea
            readOnly
            value={value}
            rows={Math.min(6, Math.max(1, Math.ceil(value.length / 56)))}
            aria-label={fallbackLabel ?? `${label} text to copy manually`}
            onFocus={(event) => event.currentTarget.select()}
            className="w-full rounded-lg border border-blush-200 bg-white p-2 font-mono text-xs text-ink dark:border-blush-800 dark:bg-blush-900 dark:text-ink-dark"
          />
        </span>
      )}
    </span>
  );
}
