// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { VerifySiteNotice } from "../../components/VerifySite";
import { Button } from "../../components/ui/Button";
import { Card, CardTitle } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { FormErrorSummary } from "../../components/ui/FormErrorSummary";
import { PasswordInput } from "../../components/ui/PasswordInput";
import { CopyButton } from "../../components/ui/CopyButton";
import { useSensitiveField } from "../../components/useSensitiveField";
import {
  CreateFlowProgress,
  type CreateStage,
} from "../../components/CreateFlowProgress";
import { useLeaveGuard } from "../../components/useLeaveGuard";
import { useLocale } from "../../components/LocaleProvider";
import { useWallet } from "../../components/WalletProvider";
import { createWallet, finalizeWallet, isValidSecretKey } from "../../lib/wallet/wallet";
import { MIN_PASSWORD_LENGTH } from "../../lib/wallet/keystore";
import { estimatePasswordStrength } from "../../lib/wallet/password-strength";
import { friendlyErrorMessage } from "../../lib/errors";
import { recordBackupConfirmed } from "../../lib/wallet/security-log";
import { BackupVerification } from "../../components/BackupVerification";
import {
  saveBackupVerification,
  type BackupVerificationStatus,
} from "../../lib/backup-verification";

/**
 * The recovery guide lives in the repository docs; the app does not serve
 * docs itself, so help copy links to it on GitHub (external-link pattern
 * matches the explorer links elsewhere in the app).
 */
const RECOVERY_GUIDE_URL = "https://github.com/NoctraHQ/Nyx/blob/main/docs/recovery.md";

/** Which step of the setup flow the user is on. */
type Stage = CreateStage;

const LEAVE_MESSAGE =
  "Your secret key is shown only once and will not be shown again. " +
  "If you leave now without saving it, you may lose access to this wallet. Leave anyway?";

/**
 * Wallet setup: create a brand-new keypair (with a one-time secret key
 * display and explicit backup confirmation) or import an existing secret
 * key, then set the password that encrypts it. The secret key lives in this
 * component's state only until `finalizeWallet` encrypts it; it is never
 * logged, placed in the URL, or stored in plain text.
 */
export default function CreateWalletPage() {
  const router = useRouter();
  const { t, dir } = useLocale();
  const { walletStatus, friendlyError } = useWallet();
  const arrow = dir === "rtl" ? "←" : "→";

  const [stage, setStage] = useState<Stage>("choice");
  const [mode, setMode] = useState<"create" | "import">("create");
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [secretKey, setSecretKey] = useState<string | null>(null);
  const [importValue, setImportValue] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [confirmedBackup, setConfirmedBackup] = useState(false);
  const [backupOutcome, setBackupOutcome] =
    useState<BackupVerificationStatus>("unverified");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [replaceAcknowledged, setReplaceAcknowledged] = useState(false);

  // Armed only while the one-time secret is on screen and not yet confirmed
  // as saved; disarms on confirmation and never runs on any other step.
  useLeaveGuard(
    stage === "backup" && secretKey !== null && !confirmedBackup,
    LEAVE_MESSAGE
  );
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [submitCount, setSubmitCount] = useState(0);
  const errorSummaryRef = useRef<HTMLDivElement>(null);

  const clearSensitive = useCallback(() => {
    setPassword("");
    setConfirmPassword("");
    setImportValue("");
    setSecretKey(null);
    setConfirmedBackup(false);
    // The backup step requires the secret key to render. Return to a valid
    // setup screen instead of leaving the user on an empty conditional step.
    setPublicKey(null);
    setStage("choice");
    setMode("create");
    setError(null);
    setImportError(null);
  }, []);
  useSensitiveField(clearSensitive);

  const storageUnavailable = walletStatus === "unavailable";
  const replacing =
    walletStatus === "locked" ||
    walletStatus === "unlocked" ||
    walletStatus === "damaged";
  const canStart =
    !storageUnavailable &&
    walletStatus !== "checking" &&
    (!replacing || replaceAcknowledged);

  const strength = useMemo(
    () => estimatePasswordStrength(password, { publicKey }),
    [password, publicKey]
  );
  const passwordReady =
    password.length >= MIN_PASSWORD_LENGTH && confirmPassword === password;

  const startCreate = () => {
    if (!canStart) return;
    setError(null);
    const created = createWallet();
    setMode("create");
    setPublicKey(created.publicKey);
    setSecretKey(created.secretKey);
    setStage("backup");
  };

  const startImport = () => {
    if (!canStart) return;
    setError(null);
    setImportError(null);
    setMode("import");
    setPublicKey(null);
    setSecretKey(null);
    setStage("password");
  };

  const continueFromBackup = () => {
    if (!confirmedBackup || !secretKey) return;
    // Records the confirmation tick only — not proof the backup is
    // correct; guided re-entry verification (#29) follows. See #25.
    recordBackupConfirmed();
    setError(null);
    // Guided verification (issue #29): reproduce the secret from the
    // offline backup before a password is set. Skipping is explicit and
    // recorded as unverified; creation cannot silently skip this step.
    setStage("verify");
  };

  const restartCreate = () => {
    setSecretKey(null);
    setPublicKey(null);
    setConfirmedBackup(false);
    setBackupOutcome("unverified");
    setError(null);
    setStage("choice");
  };

  const fieldErrors: { fieldId: string; message: string }[] = [];
  if (submitAttempted && mode === "import" && !isValidSecretKey(importValue.trim())) {
    fieldErrors.push({ fieldId: "create-secret-key", message: "Enter a valid Stellar secret key (starts with S, 56 characters)." });
  }
  if (submitAttempted && password.length < MIN_PASSWORD_LENGTH) {
    fieldErrors.push({ fieldId: "create-password", message: `Choose a password of at least ${MIN_PASSWORD_LENGTH} characters.` });
  }
  if (submitAttempted && confirmPassword !== password) {
    fieldErrors.push({ fieldId: "create-confirm-password", message: "The two passwords do not match." });
  } else if (submitAttempted && confirmPassword.length < MIN_PASSWORD_LENGTH) {
    fieldErrors.push({ fieldId: "create-confirm-password", message: `Confirm your password (at least ${MIN_PASSWORD_LENGTH} characters).` });
  }

  useEffect(() => {
    if (submitCount > 0 && fieldErrors.length > 0) {
      errorSummaryRef.current?.focus();
    }
    // Focus only on a fresh submit attempt, never while typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submitCount]);

  const submit = async () => {
    setSubmitAttempted(true);
    setSubmitCount((c) => c + 1);
    const secret = mode === "create" ? secretKey : importValue.trim();
    if (!secret || !isValidSecretKey(secret)) {
      if (mode === "import") {
        setImportError(t("create.invalidSecretKey"));
      } else {
        setError(t("create.lostGeneratedKey"));
      }
      setTimeout(() => errorSummaryRef.current?.focus(), 0);
      return;
    }
    if (!passwordReady) {
      setError(
        confirmPassword !== password
          ? t("create.passwordMismatch")
          : t("create.passwordTooShort", { minLength: MIN_PASSWORD_LENGTH })
      );
      setTimeout(() => errorSummaryRef.current?.focus(), 0);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const address = await finalizeWallet(secret, password);
      // Non-secret flag only; import proves possession, create records the
      // verification outcome (verified or explicitly skipped).
      saveBackupVerification(mode === "import" ? "verified" : backupOutcome, address);
      // Scrub the plaintext key and password from this component's state.
      setSecretKey(null);
      setImportValue("");
      setPassword("");
      setConfirmPassword("");
      setStage("done");
      router.replace("/");
    } catch (e) {
      console.error(friendlyErrorMessage(e));
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  if (storageUnavailable) {
    return (
      <div className="mx-auto flex max-w-md flex-col gap-5">
        <VerifySiteNotice variant="create" />
        <Card>
          <CardTitle>Wallet storage is unavailable</CardTitle>
          <p className="text-sm text-ink dark:text-ink-dark">
            This browser is blocking site storage, so Nyx cannot read or safely create or
            import a wallet. This is different from having no wallet: allow site storage
            for this origin, or leave private browsing, then reload.
          </p>
          <div className="mt-4">
            <Button onClick={() => window.location.reload()}>Reload</Button>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-md flex-col gap-5">
      <CreateFlowProgress mode={mode} stage={stage} />
      <VerifySiteNotice variant="create" />
      {replacing && stage === "choice" && (
        <div className="rounded-xl border border-danger/30 bg-danger/5 p-4 text-sm text-ink dark:text-ink-dark">
          {walletStatus === "damaged"
            ? "This browser holds wallet data that Nyx cannot read in this build. If a newer version of Nyx saved it, open the newer build instead of replacing it."
            : "This browser already holds a wallet."}{" "}
          Creating or importing a new one
          <span className="font-medium"> replaces and erases it</span> — make sure the
          current wallet&apos;s secret key is backed up first.{" "}
          <button
            type="button"
            className="font-medium text-blush-500 hover:text-blush-600"
            onClick={() => router.replace("/unlock")}
          >
            {walletStatus === "damaged" ? `Go to recovery ${arrow}` : `${t("create.goToUnlock")} ${arrow}`}
          </button>
          <label htmlFor="create-replace-acknowledged" className="mt-3 flex items-start gap-2 text-sm text-ink dark:text-ink-dark">
            <input
              id="create-replace-acknowledged"
              type="checkbox"
              checked={replaceAcknowledged}
              onChange={(e) => setReplaceAcknowledged(e.target.checked)}
              className="mt-0.5 accent-blush-500"
            />
            I understand this replaces the existing stored data, and I have my secret key
            backup saved somewhere safe.
          </label>
        </div>
      )}

      {stage === "choice" && (
        <Card>
          <CardTitle>{t("create.title")}</CardTitle>
          <p className="text-sm text-dim dark:text-dim-dark">{t("create.intro")}</p>
          <p className="mt-2 text-sm text-dim dark:text-dim-dark">
            {t("create.noRecovery")}{" "}
            <a
              href={RECOVERY_GUIDE_URL}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-blush-500 hover:text-blush-600"
            >
              {t("create.recoveryGuide")} {arrow}
            </a>
          </p>
          <div className="mt-4 flex flex-col gap-3">
            <Button onClick={startCreate} disabled={!canStart}>
              {t("create.createButton")}
            </Button>
            <Button variant="secondary" onClick={startImport} disabled={!canStart}>
              {t("create.importButton")}
            </Button>
          </div>
        </Card>
      )}

      {stage === "backup" && publicKey && secretKey && (
        <Card>
          <CardTitle>{t("create.backupTitle")}</CardTitle>
          <p className="text-sm text-ink dark:text-ink-dark">{t("create.backupWarning")}</p>
          <ReadOnlyField
            label={t("create.publicKeyLabel")}
            value={publicKey}
            copyLabel={t("create.copy")}
            copyable
            copiedLabel={t("create.copied")}
          />
          <div className="mt-3">
            <ReadOnlyField
              label={t("create.secretKeyLabel")}
              value={secretKey}
              copyLabel={t("create.copy")}
              copiedLabel={t("create.copied")}
              danger
            />
          </div>
          <label htmlFor="create-backup-confirmed" className="mt-4 flex items-start gap-2 text-sm text-ink dark:text-ink-dark">
            <input
              id="create-backup-confirmed"
              type="checkbox"
              checked={confirmedBackup}
              onChange={(e) => setConfirmedBackup(e.target.checked)}
              className="mt-0.5 accent-blush-500"
            />
            {t("create.backupConfirmCheckbox")}
          </label>
          <div className="mt-4">
            <Button onClick={continueFromBackup} disabled={!confirmedBackup}>
              {t("create.continue")}
            </Button>
          </div>
        </Card>
      )}

      {stage === "verify" && secretKey && (
        <Card>
          <CardTitle>Verify your backup</CardTitle>
          <BackupVerification
            mode="create"
            createdSecret={secretKey}
            onVerified={() => {
              setBackupOutcome("verified");
              setStage("password");
            }}
            onSkip={() => {
              setBackupOutcome("unverified");
              setStage("password");
            }}
            onRestart={restartCreate}
          />
        </Card>
      )}

      {stage === "password" && (
        <Card>
          <CardTitle>
            {mode === "create"
              ? t("create.passwordTitleCreate")
              : t("create.passwordTitleImport")}
          </CardTitle>
          {mode === "import" && (
            <p className="mb-4 text-sm text-dim dark:text-dim-dark">{t("create.importIntro")}</p>
          )}
          {mode === "import" && (
            <div className="mb-4">
              <Input
                id="create-secret-key"
                label={t("create.secretKeyFieldLabel")}
                required
                autoCapitalize="none"
                autoCorrect="off"
                placeholder="S…"
                dir="ltr"
                value={importValue}
                onChange={(e) => setImportValue(e.target.value)}
                error={importError ?? (submitAttempted && !isValidSecretKey(importValue.trim()) ? t("create.invalidSecretKey") : undefined)}
                hint={t("create.secretKeyHint")}
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          )}
          <form
            className="flex flex-col gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <FormErrorSummary ref={errorSummaryRef} errors={fieldErrors} />
            <div>
              <PasswordInput
                id="create-password"
                label={t("create.passwordLabel")}
                required
                error={submitAttempted && password.length < MIN_PASSWORD_LENGTH ? t("create.passwordTooShort", { minLength: MIN_PASSWORD_LENGTH }) : undefined}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                hint={`Nyx asks for this password to encrypt your wallet in this browser, and cannot reset it for you. Support will never ask for it or your secret key. At least ${MIN_PASSWORD_LENGTH} characters. If you forget it, only your secret key backup can restore access, with a new password.`}
                autoComplete="new-password"
              />
              <StrengthMeter
                score={strength.score}
                label={strength.label}
                strengthText={t("create.strengthLabel", { label: strength.label })}
                suggestions={strength.suggestions}
              />
            </div>
            <PasswordInput
              id="create-confirm-password"
              label={t("create.confirmPasswordLabel")}
              required
              hint="Type it again to catch typos. Nyx support will never ask for your password or secret key."
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              error={
                confirmPassword.length > 0 && confirmPassword !== password
                  ? t("create.passwordMismatch")
                  : submitAttempted && confirmPassword.length < MIN_PASSWORD_LENGTH
                    ? `Confirm your password (at least ${MIN_PASSWORD_LENGTH} characters).`
                    : undefined
              }
              autoComplete="new-password"
            />
            {error && <p className="text-sm text-danger dark:text-danger-dark">{error}</p>}
            <div className="flex gap-3">
              {mode === "import" && (
                <Button type="button" variant="secondary" onClick={() => setStage("choice")}>
                  {t("create.back")}
                </Button>
              )}
              <Button type="submit" disabled={busy || !passwordReady}>
                {busy
                  ? t("create.encrypting")
                  : mode === "import"
                    ? t("create.submitImport")
                    : t("create.submitCreate")}
              </Button>
            </div>
            <p className="text-xs text-dim dark:text-dim-dark">
              Encryption runs in your browser (AES-GCM, 600,000 key-derivation steps),
              which takes a second or two.
            </p>
          </form>
        </Card>
      )}

      {stage === "done" && (
        <Card>
          <CardTitle>Wallet ready</CardTitle>
          <p className="text-sm text-dim dark:text-dim-dark" role="status">
            Your wallet is encrypted and saved. Taking you to your dashboard…
          </p>
        </Card>
      )}
    </div>
  );
}

/**
 * Monospace, selectable display for key material. Only public values get a
 * copy button (issue #22): the secret key is never offered for copying,
 * because clipboard managers and sync services silently retain it. Write
 * the secret down instead.
 */
function ReadOnlyField({
  label,
  value,
  copyLabel,
  copiedLabel,
  danger = false,
  copyable = false,
}: {
  label: string;
  value: string;
  copyLabel: string;
  copiedLabel: string;
  danger?: boolean;
  copyable?: boolean;
}) {
  return (
    <div className="mt-4">
      <p className="text-sm font-medium text-ink dark:text-ink-dark">{label}</p>
      <div className="mt-1 flex items-center gap-2">
        <code
          dir="ltr"
          className={`flex-1 break-all rounded-xl border bg-blush-50 dark:bg-blush-900 p-3 font-mono text-xs ${
            danger ? "border-danger/40 text-danger dark:text-danger-dark" : "border-blush-200 dark:border-blush-800 text-ink dark:text-ink-dark"
          }`}
        >
          {value}
        </code>
        {copyable && (
          <CopyButton value={value} label={copyLabel} copiedLabel={copiedLabel} variant="ghost" />
        )}
      </div>
      {danger && (
        <p className="mt-1 text-xs text-dim dark:text-dim-dark">
          No copy button on purpose: clipboard managers and sync services can
          retain copied secrets. Write this key down somewhere safe instead.
        </p>
      )}
    </div>
  );
}

function StrengthMeter({
  score,
  label,
  strengthText,
  suggestions,
}: {
  score: number;
  label: string;
  strengthText: string;
  suggestions: string[];
}) {
  const tone =
    label === "Weak" ? "bg-danger" : label === "Fair" ? "bg-blush-500" : "bg-success";
  return (
    <div aria-live="polite" className={score === 0 ? "sr-only" : "mt-2"}>
      {score > 0 && (
        <>
          <div className="flex items-center gap-2">
            <div className="flex h-1.5 flex-1 gap-1" aria-hidden="true">
              {[1, 2, 3, 4, 5].map((step) => (
                <div
                  key={step}
                  className={`flex-1 rounded-full ${step <= score ? tone : "bg-blush-200"}`}
                />
              ))}
            </div>
            <span className="text-xs font-medium text-dim dark:text-dim-dark">{strengthText}</span>
          </div>
          {suggestions.length > 0 && (
            <ul className="mt-1.5 list-disc space-y-0.5 ps-4 text-xs text-dim dark:text-dim-dark">
              {suggestions.map((tip) => (
                <li key={tip}>{tip}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
