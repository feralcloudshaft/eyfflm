// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
"use client";

import { useCallback, useEffect, useState } from "react";

import { Button } from "./ui/Button";
import { Card, CardTitle } from "./ui/Card";
import { useWallet } from "./WalletProvider";
import {
  clearSecurityLog,
  loadSecurityLog,
  subscribeSecurityLog,
  SECURITY_LOG_STORAGE_KEY,
  type SecurityLogEntry,
  type SecurityLogSnapshot,
} from "../lib/wallet/security-log";

/**
 * Security activity viewer (issue #25): the local, non-sensitive event
 * log from `lib/wallet/security-log.ts`, in plain language.
 *
 * **Unlocked-only, deliberately.** Even though entries hold no address,
 * amount, or secret, their timestamps reveal when this wallet is used.
 * A locked viewer would hand that usage pattern to anyone holding the
 * device, so while locked (or checking / no wallet) this renders only
 * an explanation — no entries, no counts, no clear button. The status
 * page is already behind `WalletGate`; this gate is defence in depth
 * so the component stays safe wherever it is reused.
 *
 * Honesty rules for the copy below: the log is local and editable by
 * anyone with device access, so it is presented as a record to glance
 * at, never as proof; times are device-clock times; clearing removes
 * only this browser's copy.
 */

/** Plain-language label per entry. Detail only refines the lock wording. */
function entryLabel(entry: SecurityLogEntry): string {
  switch (entry.type) {
    case "unlock_succeeded":
      return "Wallet unlocked";
    case "unlock_failed":
      return "Unlock attempt failed";
    case "wallet_locked":
      return entry.detail === "manual"
        ? "You locked the wallet"
        : "Wallet locked (inactivity timeout or tab closed)";
    case "wallet_created_or_imported":
      return "Wallet set up or imported and opened";
    case "backup_confirmed":
      return "Backup confirmation recorded";
    case "account_summary_download_started":
      return "Account summary download started";
    case "account_summary_download_failed":
      return "Account summary download could not be prepared";
  }
}

function formatTime(at: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(at));
}

export function SecurityActivity() {
  const { walletStatus } = useWallet();
  if (walletStatus !== "unlocked") {
    return (
      <Card>
        <CardTitle>Security activity</CardTitle>
        <p className="text-sm text-dim">
          Unlock the wallet to see security activity recorded on this device. It is hidden
          while locked so that someone holding this device cannot see when the wallet is
          used.
        </p>
      </Card>
    );
  }
  // The list mounts only while unlocked, so locking unmounts it (entries
  // leave the screen in the same render) and re-unlocking starts from a
  // fresh read with no stale clear-confirmation state.
  return <SecurityActivityList />;
}

function SecurityActivityList() {
  const [snapshot, setSnapshot] = useState<SecurityLogSnapshot>(() => loadSecurityLog());
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const reload = useCallback(() => {
    setSnapshot(loadSecurityLog());
  }, []);

  // Keep an open viewer current: same-tab records (e.g. an export on
  // this page) via the module subscription, other tabs via the
  // storage event.
  useEffect(() => {
    const unsubscribe = subscribeSecurityLog(reload);
    const onStorage = (e: StorageEvent) => {
      if (e.key === SECURITY_LOG_STORAGE_KEY || e.key === null) reload();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      unsubscribe();
      window.removeEventListener("storage", onStorage);
    };
  }, [reload]);

  const { events, corrupted } = snapshot;
  const canClear = events.length > 0 || corrupted;

  const doClear = () => {
    setConfirmingClear(false);
    if (clearSecurityLog()) {
      setMessage("Security activity cleared from this browser.");
      reload();
    } else {
      setMessage(
        "Could not clear the security activity in this browser. It is still stored here."
      );
    }
  };

  return (
    <Card>
      <CardTitle>Security activity</CardTitle>
      <p className="text-sm text-dim">
        Recent unlocks, locks, and account-summary downloads recorded on this device,
        newest first. Entries never contain your password, secret key, address, or
        amounts. Times come from this device&apos;s clock, so they are only as accurate as
        that clock. This record lives in this browser and anyone with access to this
        device could edit or erase it, so treat it as a reminder, not proof — and an empty
        list does not prove nothing happened. Only the most recent activity is kept; older
        entries are removed automatically.
      </p>

      {corrupted && (
        <p aria-live="polite" className="mt-3 text-sm text-danger">
          Some stored security activity could not be read and was ignored. It may have
          been damaged or changed outside Nyx. Clearing the log below removes the
          unreadable data from this browser.
        </p>
      )}

      {events.length === 0 ? (
        <p className="mt-3 text-sm text-dim">
          No security activity recorded on this device yet.
        </p>
      ) : (
        <ul className="mt-3 space-y-2">
          {events.map((entry, i) => (
            <li
              key={`${entry.at}-${entry.type}-${i}`}
              className="flex flex-wrap justify-between gap-2 text-sm"
            >
              <span className="text-ink">{entryLabel(entry)}</span>
              <time dateTime={new Date(entry.at).toISOString()} className="text-dim">
                {formatTime(entry.at)}
              </time>
            </li>
          ))}
        </ul>
      )}

      {message && (
        <p aria-live="polite" className="mt-3 text-sm text-dim">
          {message}
        </p>
      )}

      {canClear &&
        (confirmingClear ? (
          <div className="mt-4">
            <p className="text-sm text-ink">
              Clear security activity from this browser? This removes the entries stored
              here only — it cannot remove screenshots, copies, or browser backups made
              earlier, it does not affect your wallet, and new activity will be recorded
              again afterwards.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="danger" onClick={doClear}>
                Confirm clear
              </Button>
              <Button variant="secondary" onClick={() => setConfirmingClear(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-4">
            <Button variant="secondary" onClick={() => setConfirmingClear(true)}>
              Clear security activity
            </Button>
          </div>
        ))}
    </Card>
  );
}
