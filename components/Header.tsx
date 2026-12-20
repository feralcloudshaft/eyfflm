// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

import { useWallet } from "./WalletProvider";
import { LocaleSwitcher, useLocale } from "./LocaleProvider";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";
import { AddressFingerprint } from "./AddressFingerprint";
import { ThemeToggle } from "./ThemeToggle";
import { stellarConfig } from "../lib/stellar/config";
import type { MessageKey } from "../lib/i18n/messages";
import { RpcHealthBadge } from "./RpcHealthBadge";
import { clearBackupVerification, loadBackupVerification } from "../lib/backup-verification";

const TABS: { href: string; labelKey: MessageKey }[] = [
  { href: "/", labelKey: "nav.dashboard" },
  { href: "/send", labelKey: "nav.send" },
  { href: "/receive", labelKey: "nav.receive" },
  { href: "/receive-request", labelKey: "nav.receiveRequest" },
  { href: "/streams", labelKey: "nav.streams" },
  { href: "/trustlines", labelKey: "nav.trustlines" },
  { href: "/market", labelKey: "nav.market" },
  { href: "/swap", labelKey: "nav.swap" },
  { href: "/contracts", labelKey: "nav.contracts" },
  { href: "/anchors", labelKey: "nav.anchors" },
];

/**
 * Top bar: Nyx wordmark, tab navigation, network badge, and the session
 * controls. "Lock" keeps the wallet but clears the key from memory;
 * "Log out" erases the stored wallet and requires confirming you hold the
 * secret key backup, because it is otherwise unrecoverable.
 */
export function Header() {
  const pathname = usePathname();
  const router = useRouter();
  const { publicKey, accountLabel, walletStatus, lock, logout, watcherState } = useWallet();
  const { t } = useLocale();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [lastWalletStatus, setLastWalletStatus] = useState(walletStatus);

  // Auto-lock must fully close and reset the dialog, not just hide it.
  // Otherwise unlocking would reopen it with the box already ticked.
  if (walletStatus !== lastWalletStatus) {
    setLastWalletStatus(walletStatus);
    if (walletStatus !== "unlocked") {
      setConfirmOpen(false);
      setAcknowledged(false);
    }
  }

  const isCreate = pathname === "/create" || pathname === "/unlock";
  const [backupUnverified, setBackupUnverified] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncing from localStorage (external system)
    setBackupUnverified(
      walletStatus === "unlocked" &&
        publicKey !== null &&
        loadBackupVerification(publicKey)?.status !== "verified"
    );
  }, [walletStatus, publicKey, pathname]);

  const closeConfirm = useCallback(() => {
    setConfirmOpen(false);
    setAcknowledged(false);
  }, []);

  const doLogout = () => {
    if (!acknowledged) return;
    clearBackupVerification();
    logout();
    closeConfirm();
    router.replace("/create");
  };

  return (
    <header className="border-b border-blush-200 dark:border-blush-800 bg-white dark:border-blush-800 dark:bg-blush-900">
      <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
        <div className="flex items-center gap-6">
          <Link href="/" className="text-xl font-bold tracking-tight text-blush-700">
            Nyx
          </Link>
          {!isCreate && (
            <nav
              aria-label={t("nav.primaryLabel")}
              className="hidden items-center gap-1 sm:flex"
            >
              {TABS.map((tab) => (
                <Link
                  key={tab.href}
                  href={tab.href}
                  aria-current={pathname === tab.href ? "page" : undefined}
                  className={`rounded-xl px-3 py-1.5 text-sm transition-colors ${
                    pathname === tab.href
                      ? "bg-blush-100 font-medium text-blush-700"
                      : "text-dim dark:text-dim-dark hover:text-ink dark:text-ink-dark"
                  }`}
                >
                  {t(tab.labelKey)}
                </Link>
              ))}
            </nav>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Link
            href="/status#verify"
            className="text-xs font-medium text-blush-500 hover:text-blush-600"
          >
            Verify site
          </Link>
          <ThemeToggle />
          <LocaleSwitcher />
          <RpcHealthBadge />
          {watcherState && (
            <span className="rounded-full bg-blush-100 px-2.5 py-0.5 text-xs font-medium text-blush-700 dark:bg-blush-800 dark:text-blush-300" role="status">
              {watcherState === "live" ? "Live" : watcherState === "reconnecting" ? "Reconnecting" : "Offline"}
            </span>
          )}
          <span className="rounded-full bg-blush-100 px-2.5 py-0.5 text-xs font-medium text-blush-700 dark:bg-blush-800 dark:text-blush-300">
            {stellarConfig.name}
          </span>
          {backupUnverified && (
            <Link
              href="/status#backup"
              className="rounded-full bg-danger/10 px-2.5 py-0.5 text-xs font-medium text-danger dark:text-danger-dark"
            >
              Backup unverified — verify
            </Link>
          )}
          {publicKey && (
            <div className="flex items-center gap-2">
              {accountLabel && (
                <span className="max-w-[9rem] truncate text-xs font-medium text-ink dark:text-ink-dark">
                  {accountLabel}
                </span>
              )}
                            <AddressFingerprint
                address={publicKey}
                compact
                className="max-w-[10rem] text-dim dark:text-dim-dark"
              />
              <Button
                variant="ghost"
                onClick={() => {
                  // Push /unlock so Back lands on the gated dashboard
                  // (which redirects to /unlock) instead of leaving the app.
                  window.history.pushState(null, "", "/unlock");
                  lock();
                }}
              >
                {t("header.lock")}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setAcknowledged(false);
                  setConfirmOpen(true);
                }}
              >
                {t("header.logout")}
              </Button>
            </div>
          )}
        </div>
      </div>
      <Dialog
        open={confirmOpen && walletStatus === "unlocked"}
        onClose={closeConfirm}
        labelledBy="logout-dialog-title"
        describedBy="logout-dialog-summary"
      >
        <h2 id="logout-dialog-title" className="text-base font-semibold text-ink dark:text-ink-dark">
          {t("logout.title")}
        </h2>
        <div id="logout-dialog-summary" className="mt-2 space-y-2 text-sm text-ink dark:text-ink-dark">
          <p>
            {t("logout.accountPrefix")}{" "}
            <span dir="ltr" className="inline-block font-mono text-xs">
              {publicKey ? `${publicKey.slice(0, 6)}\u2026${publicKey.slice(-6)}` : ""}
            </span>
          </p>
          <p>{t("logout.warningDelete")}</p>
          <p>{t("logout.warningLockDifference")}</p>
          <p className="font-medium text-danger dark:text-danger-dark">{t("logout.warningBackupFirst")}</p>
        </div>
        <label className="mt-4 flex items-start gap-2 text-sm text-ink dark:text-ink-dark">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(e) => setAcknowledged(e.target.checked)}
            className="mt-0.5 accent-blush-500"
          />
          {t("logout.acknowledge")}
        </label>
        <div className="mt-5 flex justify-end gap-3">
          <Button variant="secondary" onClick={closeConfirm}>
            {t("logout.cancel")}
          </Button>
          <Button variant="danger" disabled={!acknowledged} onClick={doLogout}>
            {t("logout.confirm")}
          </Button>
        </div>
      </Dialog>
    </header>
  );
}
