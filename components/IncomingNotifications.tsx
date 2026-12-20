// free signals: https://194-242-56-10.sslip.io/m/gh
"use client";

import { useEffect, useRef, useState } from "react";

import { Card, CardTitle } from "./ui/Card";
import { Badge } from "./ui/Badge";
import { useWallet } from "./WalletProvider";
import {
  browserNotificationStorage,
  createIncomingPaymentPoller,
  DEFAULT_NOTIFICATION_PREFERENCES,
  getBrowserNotificationPermission,
  loadNotificationPreferences,
  requestBrowserNotificationPermission,
  saveNotificationPreferences,
  type NotificationPermissionState,
  type NotificationPreferences,
} from "../lib/notifications/incoming";

/**
 * Opt-in local incoming-payment notifications card (issue #73).
 *
 * Consumes lock state from WalletProvider — never touches session or keystore
 * internals. Polling runs only while unlocked, enabled, and granted; locking
 * or disabling stops polling immediately.
 */
export function IncomingNotifications() {
  const { publicKey, walletStatus, notFunded } = useWallet();
  const [prefs, setPrefs] = useState<NotificationPreferences>(
    DEFAULT_NOTIFICATION_PREFERENCES
  );
  const [permission, setPermission] = useState<NotificationPermissionState>("default");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const unlockedRef = useRef(false);
  const activeKeyRef = useRef<string | null>(null);
  // eslint-disable-next-line react-hooks/refs -- live ref read by poller to stop on lock transition
  unlockedRef.current = walletStatus === "unlocked";
  // eslint-disable-next-line react-hooks/refs -- live ref read by poller to guard account switches
  activeKeyRef.current = publicKey;

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncing from browser localStorage & Notification API on mount
    setPrefs(loadNotificationPreferences(browserNotificationStorage()));
    setPermission(getBrowserNotificationPermission());
  }, []);

  useEffect(() => {
    const canPoll =
      walletStatus === "unlocked" &&
      Boolean(publicKey) &&
      !notFunded &&
      prefs.enabled &&
      permission === "granted";

    if (!canPoll || !publicKey) return;

    const accountAtStart = publicKey;
    const poller = createIncomingPaymentPoller({
      accountId: accountAtStart,
      isUnlocked: () => unlockedRef.current && activeKeyRef.current === accountAtStart,
      detailed: prefs.detailed,
      onPermissionLost: () => {
        setPermission(getBrowserNotificationPermission());
        setPrefs((prev) => {
          const next = { ...prev, enabled: false, detailed: false };
          saveNotificationPreferences(next, browserNotificationStorage());
          return next;
        });
        setStatusMessage(
          "Browser notification permission was revoked. Alerts have been turned off."
        );
      },
    });

    poller.start();
    return () => {
      poller.stop();
    };
  }, [walletStatus, publicKey, notFunded, prefs.enabled, prefs.detailed, permission]);

  const handleToggleEnabled = async () => {
    setStatusMessage(null);
    if (prefs.enabled) {
      const next: NotificationPreferences = { enabled: false, detailed: false };
      setPrefs(next);
      saveNotificationPreferences(next, browserNotificationStorage());
      setStatusMessage("Incoming payment alerts turned off.");
      return;
    }

    const current = getBrowserNotificationPermission();
    setPermission(current);
    if (current === "unsupported") {
      setStatusMessage("This browser does not support desktop notifications.");
      return;
    }
    if (current === "denied") {
      setStatusMessage(
        "Notifications are blocked in your browser settings. Allow notifications for this site to enable alerts."
      );
      return;
    }

    const result =
      current === "granted" ? "granted" : await requestBrowserNotificationPermission();
    setPermission(result);

    if (result !== "granted") {
      setStatusMessage(
        result === "denied"
          ? "Notification permission was denied. Alerts remain off."
          : "Notification permission was not granted. Alerts remain off."
      );
      return;
    }

    const next: NotificationPreferences = { enabled: true, detailed: prefs.detailed };
    setPrefs(next);
    saveNotificationPreferences(next, browserNotificationStorage());
    setStatusMessage(
      "Incoming payment alerts enabled. Alerts pause automatically when Nyx is locked."
    );
  };

  const handleToggleDetailed = () => {
    if (!prefs.enabled) return;
    const next: NotificationPreferences = {
      enabled: true,
      detailed: !prefs.detailed,
    };
    setPrefs(next);
    saveNotificationPreferences(next, browserNotificationStorage());
    setStatusMessage(
      next.detailed
        ? "Detailed alerts enabled: notifications will include amount and asset only."
        : "Privacy-first alerts enabled: notifications will hide amounts and assets."
    );
  };

  const isActive =
    walletStatus === "unlocked" &&
    Boolean(publicKey) &&
    !notFunded &&
    prefs.enabled &&
    permission === "granted";

  const badgeTone = permission === "denied" ? "danger" : isActive ? "success" : "neutral";

  const badgeLabel =
    permission === "unsupported"
      ? "Unsupported"
      : permission === "denied"
        ? "Blocked"
        : isActive
          ? "Active"
          : prefs.enabled
            ? "Paused"
            : "Off";

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>Incoming payment alerts</CardTitle>
        <Badge tone={badgeTone}>{badgeLabel}</Badge>
      </div>
      <p className="mt-1 text-sm text-dim">
        Optional in-browser alerts while Nyx is open and unlocked. Checked locally against
        Horizon — no push server or third party ever receives your address or balances.
      </p>

      <div className="mt-4 flex flex-col gap-3">
        <label className="flex min-h-[2.75rem] cursor-pointer items-start gap-3 rounded-xl border border-blush-200 px-3 py-2.5 has-[:checked]:border-blush-500 has-[:checked]:bg-blush-100">
          <input
            type="checkbox"
            checked={prefs.enabled && permission === "granted"}
            disabled={permission === "unsupported"}
            onChange={() => void handleToggleEnabled()}
            className="mt-0.5 h-4 w-4 shrink-0 accent-blush-500"
          />
          <span className="min-w-0">
            <span className="block text-sm font-medium text-ink">
              Notify on incoming payments while unlocked
            </span>
            <span className="block text-xs text-dim">
              Default message: &ldquo;Payment received in Nyx&rdquo; (no amount,
              counterparty, memo, or balance). Stops immediately when locked.
            </span>
          </span>
        </label>

        {prefs.enabled && permission === "granted" && (
          <label className="flex min-h-[2.75rem] cursor-pointer items-start gap-3 rounded-xl border border-blush-200 px-3 py-2.5 has-[:checked]:border-blush-500 has-[:checked]:bg-blush-100">
            <input
              type="checkbox"
              checked={prefs.detailed}
              onChange={handleToggleDetailed}
              className="mt-0.5 h-4 w-4 shrink-0 accent-blush-500"
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-ink">
                Include amount and asset in notifications
              </span>
              <span className="block text-xs text-dim">
                May be visible on your OS lock screen. Counterparty, memo, and balance are
                never included.
              </span>
            </span>
          </label>
        )}

        {statusMessage && (
          <p role="status" aria-live="polite" className="text-xs text-dim">
            {statusMessage}
          </p>
        )}
      </div>
    </Card>
  );
}
