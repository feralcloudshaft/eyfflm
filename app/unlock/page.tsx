"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { VerifySiteNotice } from "../../components/VerifySite";
import { Button } from "../../components/ui/Button";
import { Card, CardTitle } from "../../components/ui/Card";
import { FormErrorSummary } from "../../components/ui/FormErrorSummary";
import { PasswordInput } from "../../components/ui/PasswordInput";
import { useSensitiveField } from "../../components/useSensitiveField";
import { useLocale } from "../../components/LocaleProvider";
import { useWallet } from "../../components/WalletProvider";
import {
  INACTIVITY_TIMEOUT_MS,
  KeystoreMissingError,
  inspectStoredWallet,
  unlockWithPassword,
} from "../../lib/wallet/wallet";
import {
  KeystoreCorruptedError,
  type DamagedKeystoreReason,
  type StoredWalletState,
} from "../../lib/wallet/storage";
import { WalletPasswordError } from "../../lib/wallet/keystore";
import { friendlyErrorMessage } from "../../lib/errors";
import { recordUnlockFailed } from "../../lib/wallet/security-log";
import { lockReasonCopy } from "../../lib/auto-lock-ui";

/**
 * The recovery guide lives in the repository docs; the app does not serve
 * docs itself, so help copy links to it on GitHub (external-link pattern
 * matches the explorer links elsewhere in the app).
 */
const RECOVERY_GUIDE_URL = "https://github.com/NoctraHQ/Nyx/blob/main/docs/recovery.md";

/** What the unlock screen should render for the current storage state. */
type ViewState =
  | { kind: "checking" }
  | { kind: "locked"; publicKey: string }
  | { kind: "damaged"; reason: DamagedKeystoreReason }
  | { kind: "unavailable" };

function damagedCopy(reason: DamagedKeystoreReason): string {
  if (reason === "newer-version") {
    return "This browser holds a wallet saved by a newer version of Nyx. This build cannot read it. Open the same site with the newer build to unlock it.";
  }
  if (reason === "unsupported-version") {
    return "This browser holds wallet data in a schema version this build does not support. It cannot be unlocked here.";
  }
  return "The stored wallet data is damaged and cannot be decrypted. This is not an empty browser profile — Nyx has not deleted anything.";
}

/**
 * Unlock screen: decrypts the stored wallet blob with the user's password
 * and opens an in-memory session. A wrong password and tampered data show
 * the same generic message. "No wallet", "locked wallet", "damaged wallet",
 * and "storage unavailable" are distinct states; damaged data is never
 * erased unless the user explicitly confirms replacing it.
 */
export default function UnlockPage() {
  const router = useRouter();
  const { friendlyError, lockReason } = useWallet();
  const { t, dir } = useLocale();
  const arrow = dir === "rtl" ? "←" : "→";

  const [view, setView] = useState<ViewState>({ kind: "checking" });
  const [replaceAcknowledged, setReplaceAcknowledged] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const errorSummaryRef = useRef<HTMLDivElement>(null);

  const clearSensitive = useCallback(() => {
    setPassword("");
  }, []);
  useSensitiveField(clearSensitive);

  // Read the stored wallet's identity (never its key material) on mount.
  useEffect(() => {
    try {
      const stored: StoredWalletState = inspectStoredWallet();
      if (stored.state === "missing") {
        router.replace("/create");
        return;
      }
      if (stored.state === "damaged") {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- syncing from localStorage (external system) on mount
        setView({ kind: "damaged", reason: stored.reason });
        return;
      }
      if (stored.state === "unavailable") {
        setView({ kind: "unavailable" });
        return;
      }
      setView({ kind: "locked", publicKey: stored.keystore.publicKey });
    } catch (e) {
      console.error(friendlyErrorMessage(e));
      // Unknown storage access failure: do not crash or treat as no wallet.
      setView({ kind: "unavailable" });
    }
  }, [router]);

  const minutes = Math.round(INACTIVITY_TIMEOUT_MS / 60_000);
  const lockedCopy = lockReason ? lockReasonCopy(lockReason, minutes) : null;

  const submit = async () => {
    setSubmitAttempted(true);
    if (!password) {
      setTimeout(() => errorSummaryRef.current?.focus(), 0);
      return;
    }
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await unlockWithPassword(password);
      setPassword("");
      router.replace("/");
    } catch (e) {
      console.error(friendlyErrorMessage(e));
      // Display-only failure count for the local security log (#25).
      // The result is never read back here, so this cannot create a
      // lockout, delay, or oracle; the generic error below is unchanged.
      if (e instanceof WalletPasswordError) recordUnlockFailed();
      if (e instanceof KeystoreCorruptedError) {
        const stored = inspectStoredWallet();
        setView(
          stored.state === "damaged"
            ? { kind: "damaged", reason: stored.reason }
            : { kind: "damaged", reason: "invalid-shape" }
        );
        return;
      }
      // WalletPasswordError already carries a generic, non-revealing message.
      setError(
        e instanceof WalletPasswordError
          ? e.message
          : e instanceof KeystoreMissingError
            ? e.message
            : friendlyError(e)
      );
    } finally {
      setBusy(false);
    }
  };

  if (view.kind === "checking") {
    return (
      <Card className="mx-auto max-w-md">
        <p role="status" className="text-sm text-dim dark:text-dim-dark">
          Checking stored wallet…
        </p>
      </Card>
    );
  }

  if (view.kind === "unavailable") {
    return (
      <Card className="mx-auto max-w-md">
        <CardTitle>Wallet storage is unavailable</CardTitle>
        <p className="text-sm text-ink dark:text-ink-dark">
          This browser is blocking site storage, so Nyx cannot read or save a wallet. This
          is different from having no wallet: allow site storage for this origin, or leave
          private browsing, then reload.
        </p>
        <div className="mt-4">
          <Button onClick={() => window.location.reload()}>Reload</Button>
        </div>
      </Card>
    );
  }

  if (view.kind === "damaged") {
    const newerVersion = view.reason === "newer-version";
    return (
      <Card className="mx-auto max-w-md">
        <CardTitle>
          {newerVersion
            ? "Wallet saved by a newer version of Nyx"
            : "Wallet data is damaged"}
        </CardTitle>
        {newerVersion ? (
          <div className="space-y-3 text-sm text-ink dark:text-ink-dark">
            <p role="status">{damagedCopy(view.reason)}</p>
            <p>
              This browser profile holds the only copy of that newer wallet on this
              device. Do not erase this browser profile or clear site data — this build
              cannot read it, but the newer build can.
            </p>
            <ol className="list-decimal space-y-2 pl-5 text-dim dark:text-dim-dark">
              <li>
                Open the same Nyx address with the newer build. It can unlock the wallet
                and move funds.
              </li>
              <li>
                If you do not have the secret key backup, keep this browser profile and
                use the newer build. Nyx support cannot recover or downgrade it for you.
              </li>
              <li>
                Only if you have the secret key backup and need to start again in this
                build: tick the acknowledgement below to replace the newer-version data,
                then import your secret key on the next screen.
              </li>
            </ol>
          </div>
        ) : (
          <div className="space-y-3 text-sm text-ink dark:text-ink-dark">
            <p role="status">{damagedCopy(view.reason)}</p>
            <p>
              Your funds stay on-chain and are not affected by local storage damage. Nyx
              cannot decrypt damaged data or recover your password.
            </p>
            <ul className="list-disc space-y-2 pl-5 text-dim dark:text-dim-dark">
              <li>
                <span className="text-ink dark:text-ink-dark">If you saved your secret key:</span> import it
                into a new wallet. That replaces the damaged data in this browser.
              </li>
              <li>
                <span className="text-ink dark:text-ink-dark">If you did not save your secret key:</span> do
                not erase this browser profile. Keep it and ask for recovery help first.
              </li>
            </ul>
          </div>
        )}
        <label className="mt-4 flex items-start gap-2 text-sm text-ink dark:text-ink-dark">
          <input
            type="checkbox"
            checked={replaceAcknowledged}
            onChange={(e) => setReplaceAcknowledged(e.target.checked)}
            className="mt-0.5 accent-blush-500"
          />
          {newerVersion
            ? "I understand that setting up a new wallet replaces the newer-version wallet data in this browser, and I have my secret key backup if I need it."
            : "I understand that setting up a new wallet replaces the damaged data in this browser, and I have my secret key backup if I need it."}
        </label>
        <div className="mt-4 flex flex-wrap items-center gap-4">
          <Button
            onClick={() => router.replace("/create")}
            disabled={!replaceAcknowledged}
          >
            Replace damaged data and set up a wallet
          </Button>
          <a
            href={RECOVERY_GUIDE_URL}
            target="_blank"
            rel="noreferrer"
            className="text-sm font-medium text-blush-500 hover:text-blush-600"
          >
            {t("create.recoveryGuide")} {arrow}
          </a>
        </div>
      </Card>
    );
  }

  const { publicKey } = view;
  return (
    <div className="mx-auto flex max-w-md flex-col gap-4">
      <Card>
        <CardTitle>{t("unlock.title")}</CardTitle>
        {lockedCopy && (
          <div
            role="status"
            className="mb-4 rounded-xl border border-blush-200 bg-blush-50 px-3 py-2 dark:border-blush-800 dark:bg-blush-900 text-xs text-ink dark:text-ink-dark"
          >
            <p className="font-medium">{lockedCopy.title}</p>
            <p className="mt-1 text-dim dark:text-dim-dark">{lockedCopy.body}</p>
          </div>
        )}
        <p className="text-sm text-dim dark:text-dim-dark">
          {t("unlock.storedAccount")}{" "}
          <span dir="ltr" className="inline-block font-mono text-xs text-ink dark:text-ink-dark">
            {publicKey.slice(0, 8)}…{publicKey.slice(-8)}
          </span>
        </p>
        <form
          className="mt-4 flex flex-col gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <FormErrorSummary
            ref={errorSummaryRef}
            errors={
              submitAttempted && !password
                ? [{ fieldId: "unlock-password", message: "Enter your password." }]
                : error
                  ? [{ fieldId: "unlock-password", message: error }]
                  : []
            }
          />
          <PasswordInput
            id="unlock-password"
            label={t("unlock.passwordLabel")}
            required
            hint="Nyx asks for your password only here, to decrypt the wallet stored in this browser. Nyx support will never ask for your password or secret key."
            error={
              submitAttempted && !password ? "Enter your password." : (error ?? undefined)
            }
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            autoFocus
          />
          <div>
            <Button type="submit" disabled={busy}>
              {busy ? t("unlock.unlocking") : t("unlock.unlockButton")}
            </Button>
          </div>
          <p className="text-xs text-dim dark:text-dim-dark">
{t("unlock.autoLockNote", { minutes })}
          </p>
          <div className="border-t border-blush-200 pt-4">
            <p className="text-sm font-medium text-ink dark:text-ink-dark">
              {t("unlock.forgotTitle")}
            </p>
            <p className="mt-1 text-sm text-dim dark:text-dim-dark">
              There is no reset email or recovery link: Nyx has no account and never
              received your password. Your password only unlocks the encrypted copy stored
              in this browser. Your secret key backup (starts with S, 56 characters) is
              the account itself — import it to restore access and choose a new password.
              Without that backup, a locked wallet cannot be recovered.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-4">
              <button
                type="button"
                className="text-sm font-medium text-blush-500 hover:text-blush-600"
                onClick={() => router.replace("/create")}
              >
                {t("unlock.restoreWithBackup")} {arrow}
              </button>
              <a
                href={RECOVERY_GUIDE_URL}
                target="_blank"
                rel="noreferrer"
                className="text-sm font-medium text-blush-500 hover:text-blush-600"
              >
                Read the recovery guide →
              </a>
            </div>
          </div>
        </form>
      </Card>
      <VerifySiteNotice variant="unlock" />
    </div>
  );
}
