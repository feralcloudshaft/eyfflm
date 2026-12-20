/**
 * Shared clipboard policy (issue #22).
 *
 * Every copy action in Nyx goes through {@link copyText} (directly, or via
 * the `CopyButton` component) so the rules below hold in one place:
 *
 * - Writes happen only from an explicit user gesture. Callers invoke this
 *   from a click/tap handler; nothing copies on render, on a timer, or in
 *   the background.
 * - Secret-shaped payloads are refused, never written. A Stellar secret
 *   key (`S…`, 56 chars) anywhere in the payload — not just as the whole
 *   payload — makes the copy a no-op, so receipts/diagnostics that somehow
 *   picked one up cannot leak it through a copy button.
 * - Auto-clear is best-effort and race-safe. When requested and the
 *   platform lets us read the clipboard back, we clear it after the delay
 *   only if it still contains exactly what we wrote; newer user content is
 *   never wiped. When read-back is unavailable or denied we do not clear
 *   blindly. Clipboard managers and cross-device sync may retain copies
 *   regardless — UI copy must say so and never promise erasure.
 * - Failure is a value, not an exception: denial or an unavailable
 *   Clipboard API (insecure context, old browser) returns a status the UI
 *   turns into a manual-selection fallback without losing the value.
 */

export const DEFAULT_CLIPBOARD_AUTO_CLEAR_MS = 60_000;

export interface ClipboardLike {
  writeText: (text: string) => Promise<void>;
  readText?: () => Promise<string>;
}

export type CopyStatus = "copied" | "unavailable" | "denied" | "refused-secret";

export type AutoClearStatus = "scheduled" | "not-requested" | "unavailable";

export interface CopyResult {
  status: CopyStatus;
  autoClear: AutoClearStatus;
}

export interface CopyTextOptions {
  /** Clipboard implementation; defaults to `navigator.clipboard` when present. */
  clipboard?: ClipboardLike | null;
  /**
   * Clear the clipboard after this many milliseconds if it still holds the
   * copied value. `0` or omitted means no auto-clear is requested.
   */
  autoClearMs?: number;
  /** Timer injection for tests; defaults to the global timers. */
  setTimeoutFn?: (callback: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
}

/** Stellar secret seed shape: `S` + 55 base32 chars, as a standalone token. */
const SECRET_SHAPED = /\bS[A-Z2-7]{55}\b/;

export function containsSecretShapedValue(text: string): boolean {
  return SECRET_SHAPED.test(text);
}

/**
 * Short verification fingerprint for an address: first and last six
 * characters (`GABCDE…UVWXYZ`). Shown consistently on receive (what you
 * copied) and send (what you pasted) so substitution can be spotted.
 */
export function addressFingerprint(address: string): string {
  const trimmed = address.trim();
  if (trimmed.length <= 13) return trimmed;
  return `${trimmed.slice(0, 6)}…${trimmed.slice(-6)}`;
}

function defaultClipboard(): ClipboardLike | null {
  if (typeof navigator === "undefined") return null;
  const clipboard = navigator.clipboard;
  if (!clipboard || typeof clipboard.writeText !== "function") return null;
  return clipboard;
}

// The most recently scheduled auto-clear. A newer copy supersedes it, so an
// older timer can never clear a value copied after it was scheduled.
let pendingAutoClear: { handle: unknown; clear: (handle: unknown) => void } | null = null;

function cancelPendingAutoClear(): void {
  if (pendingAutoClear) {
    pendingAutoClear.clear(pendingAutoClear.handle);
    pendingAutoClear = null;
  }
}

export async function copyText(
  text: string,
  options: CopyTextOptions = {}
): Promise<CopyResult> {
  if (containsSecretShapedValue(text)) {
    return { status: "refused-secret", autoClear: "not-requested" };
  }

  const clipboard =
    options.clipboard === undefined ? defaultClipboard() : options.clipboard;
  if (!clipboard) {
    return { status: "unavailable", autoClear: "not-requested" };
  }

  try {
    await clipboard.writeText(text);
  } catch {
    return { status: "denied", autoClear: "not-requested" };
  }

  const autoClearMs = options.autoClearMs ?? 0;
  if (autoClearMs <= 0) {
    return { status: "copied", autoClear: "not-requested" };
  }
  if (typeof clipboard.readText !== "function") {
    // Without read-back we cannot tell our value from the user's newer
    // content, so we never wipe blindly.
    return { status: "copied", autoClear: "unavailable" };
  }

  const setTimeoutFn =
    options.setTimeoutFn ??
    ((callback: () => void, ms: number) => setTimeout(callback, ms));
  const clearTimeoutFn =
    options.clearTimeoutFn ??
    ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  cancelPendingAutoClear();
  const readText = clipboard.readText.bind(clipboard);
  const handle = setTimeoutFn(() => {
    pendingAutoClear = null;
    void (async () => {
      try {
        const current = await readText();
        if (current === text) {
          await clipboard.writeText("");
        }
        // Different content: the user copied something else; leave it.
      } catch {
        // Read-back denied at clear time: leave the clipboard untouched
        // rather than wiping content we cannot verify.
      }
    })();
  }, autoClearMs);
  pendingAutoClear = { handle, clear: clearTimeoutFn };

  return { status: "copied", autoClear: "scheduled" };
}
