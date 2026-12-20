// free signals: https://194-242-56-10.sslip.io/m/gh
"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname } from "next/navigation";

import { useWallet } from "./WalletProvider";
import { Button } from "./ui/Button";
import { isStandaloneDisplay } from "../lib/display-mode";

/**
 * Install prompt (issue #76).
 *
 * Self-custody guardrails, by construction:
 * - The prompt is only ever *shown* on the unlocked dashboard (`/`). It
 *   never appears on create/unlock/send, and never while locked, so it
 *   cannot interrupt a password entry or a payment. The
 *   `beforeinstallprompt` event is captured wherever it fires and held
 *   until the dashboard is reached.
 * - Installing changes nothing about custody: the installed app starts
 *   at `/`, where WalletGate routes a locked wallet to /unlock exactly
 *   as in a browser tab. No session is restored by installing, and this
 *   component reads no keystore/session state beyond the public
 *   `walletStatus` the gate itself uses.
 * - The only storage this feature writes is a dismissal flag
 *   (`"1"` under the key below) — no secret, address, or session data.
 * - No service worker is registered and nothing is cached for offline
 *   use; offline signing safety is never implied.
 */

/** localStorage key for the remembered dismissal; value is only "1". */
export const INSTALL_PROMPT_DISMISSED_KEY = "nyx.install-prompt.dismissed.v1";

/**
 * The one route the prompt may appear on. Dashboard-only keeps it out of
 * create/unlock/send (and every other transactional flow) entirely.
 */
export function isInstallPromptPathAllowed(pathname: string | null): boolean {
  return pathname === "/";
}

/**
 * iOS/iPadOS detection for the manual "Add to Home Screen" guidance,
 * shown only where `beforeinstallprompt` is unavailable. iPadOS 13+
 * reports a Macintosh user agent, so touch points break the tie.
 */
export function isIosDevice(
  userAgent: string,
  platform: string,
  maxTouchPoints: number
): boolean {
  if (/iPad|iPhone|iPod/.test(userAgent)) return true;
  return platform === "MacIntel" && maxTouchPoints > 1;
}

// Re-export for existing callers and tests.
export { isStandaloneDisplay } from "../lib/display-mode";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function readDismissed(): boolean {
  try {
    return window.localStorage.getItem(INSTALL_PROMPT_DISMISSED_KEY) === "1";
  } catch {
    // Storage blocked: treat as dismissed rather than nag every visit.
    return true;
  }
}

function rememberDismissal(): void {
  try {
    window.localStorage.setItem(INSTALL_PROMPT_DISMISSED_KEY, "1");
  } catch {
    // Storage unavailable; the in-memory state still hides it this visit.
  }
}

export function InstallPrompt() {
  const pathname = usePathname();
  const { walletStatus } = useWallet();
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  // Start hidden until storage/platform checks run, so a dismissed or
  // already-installed user never sees a flash of the prompt.
  const [dismissed, setDismissed] = useState(true);
  const [standalone, setStandalone] = useState(true);
  const [iosManual, setIosManual] = useState(false);

  useEffect(() => {
    // Sync from browser-only external state (storage, display mode, UA)
    // after mount; initial state stays hidden so there is no flash or
    // hydration mismatch.
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setDismissed(readDismissed());
      setStandalone(
        isStandaloneDisplay(
          typeof window.matchMedia === "function"
            ? window.matchMedia.bind(window)
            : undefined,
          (window.navigator as { standalone?: boolean }).standalone
        )
      );
      setIosManual(
        isIosDevice(
          window.navigator.userAgent,
          window.navigator.platform,
          window.navigator.maxTouchPoints ?? 0
        )
      );
    });

    const onBeforeInstallPrompt = (event: Event) => {
      // Hold the browser's mini-infobar; we offer install on our terms.
      event.preventDefault();
      setDeferred(event as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      setDeferred(null);
      setStandalone(true);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === INSTALL_PROMPT_DISMISSED_KEY) {
        setDismissed(event.newValue === "1");
      }
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onAppInstalled);
    window.addEventListener("storage", onStorage);
    return () => {
      cancelled = true;
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onAppInstalled);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const dismiss = useCallback(() => {
    rememberDismissal();
    setDismissed(true);
    setDeferred(null);
  }, []);

  const install = useCallback(async () => {
    if (!deferred) return;
    const event = deferred;
    setDeferred(null);
    try {
      await event.prompt();
      const choice = await event.userChoice;
      if (choice.outcome === "dismissed") {
        // Declining the native prompt is a dismissal too: don't nag.
        rememberDismissal();
        setDismissed(true);
      }
    } catch {
      // The browser refused the prompt (already used, not installable
      // any more); stay quiet rather than surface an install error.
    }
  }, [deferred]);

  const visible =
    walletStatus === "unlocked" &&
    isInstallPromptPathAllowed(pathname) &&
    !dismissed &&
    !standalone &&
    (deferred !== null || iosManual);
  if (!visible) return null;

  return (
    <section
      aria-label="Install Nyx"
      className="nyx-install-hint nyx-card fixed z-40 mx-auto w-auto max-w-md rounded-xl border border-blush-200 bg-white p-4 shadow-card dark:border-blush-800 dark:bg-blush-900"
    >
      <h2 className="text-sm font-semibold text-ink dark:text-ink-dark">Install Nyx</h2>
      <p className="mt-1 text-sm text-dim dark:text-dim-dark">
        Add Nyx to your home screen for quicker access. Installing changes nothing about
        custody: the app still starts locked and asks for your password, exactly like this
        tab.
      </p>
      {deferred !== null ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button onClick={() => void install()}>Install</Button>
          <Button variant="ghost" onClick={dismiss}>
            Not now
          </Button>
        </div>
      ) : (
        <>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-ink dark:text-ink-dark">
            <li>
              Tap the <span className="font-medium">Share</span> button in Safari.
            </li>
            <li>
              Choose <span className="font-medium">Add to Home Screen</span>.
            </li>
            <li>
              Tap <span className="font-medium">Add</span>.
            </li>
          </ol>
          <p className="mt-2 text-xs text-dim dark:text-dim-dark">
            If “Add to Home Screen” is not listed, open this page in Safari first. Only
            install from an address you trust — check it matches the site you normally
            use.
          </p>
          <div className="mt-3">
            <Button variant="ghost" onClick={dismiss}>
              Not now
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
