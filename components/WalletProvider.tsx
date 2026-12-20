// free signals: https://194-242-56-10.sslip.io/m/gh
"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Transaction } from "@stellar/stellar-sdk";

import {
  loadAccount,
  getBalances,
  getReserveInfo,
  AccountNotFundedError,
  type AccountRecord,
  type Balance,
  type ReserveInfo,
} from "../lib/stellar/account";
import { submitSignedTransaction } from "../lib/stellar/payments";
import { fetchNetworkReserveParams } from "../lib/stellar/reserves";
import {
  getPublicKey as sessionPublicKey,
  isUnlocked,
  lockSession,
  signTransactionXdr,
  startSessionWatchers,
  subscribeSession,
} from "../lib/wallet/session";
import { logoutWallet } from "../lib/wallet/wallet";
import { inspectStoredWallet } from "../lib/wallet/storage";
import {
  clearSecurityLog,
  recordSecurityEvent,
  type SecurityEventDetail,
} from "../lib/wallet/security-log";
import {
  clearWalletLockedAt,
  loadWalletLockedAt,
  recordWalletLockedAt,
} from "../lib/wallet/storage";
import { clearSendDraft, SEND_DRAFT_LOCK_GRACE_MS } from "../lib/stellar/draft";
import { clearTrackedTransactions } from "../lib/stellar/tx-tracker";
import { friendlyErrorMessage } from "../lib/errors";
import {
  clearAccountLabel as clearStoredAccountLabel,
  loadAccountLabel,
  saveAccountLabel,
} from "../lib/account-label";
import { stellarConfig } from "../lib/stellar/config";
import {
  createHorizonTransport,
  createLocalStorageCursorStore,
  eventDedupeKey,
  WatcherRegistry,
  type ConnectionState,
  type WatcherEvent,
} from "../lib/stellar/watcher";

/** One shared watcher registry: route changes never multiply subscriptions. */
const watcherRegistry = new WatcherRegistry();

/** Keep the in-memory live event list bounded; older rows come from Horizon. */
const MAX_LIVE_EVENTS = 100;

function mergeLiveEvents(
  previous: WatcherEvent[],
  incoming: WatcherEvent[]
): WatcherEvent[] {
  if (incoming.length === 0) return previous;
  const seen = new Set(previous.map(eventDedupeKey));
  const merged = [...previous];
  for (const event of incoming) {
    const key = eventDedupeKey(event);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(event);
  }
  return merged.slice(-MAX_LIVE_EVENTS);
}
import { resolveLockReason, type LockReason } from "../lib/auto-lock-ui";

/**
 * Where the self-custody wallet is in its lifecycle, independent of the
 * Horizon account state. The gate in `WalletGate` routes on this value.
 */
export type WalletStatus =
  "checking" | "none" | "locked" | "unlocked" | "damaged" | "unavailable";

/** Horizon/account state shown on the dashboard once unlocked. */
type AccountStatus = "loading" | "ready" | "error";

/** Shared wallet session: keystore presence, unlock state, balances, signing. */
interface WalletContextValue {
  /** The unlocked wallet's G-address, or null while locked/unstored. */
  publicKey: string | null;
  walletStatus: WalletStatus;
  account: AccountRecord | null;
  balances: Balance[];
  reserve: ReserveInfo | null;
  /** Optional device-local nickname, always alongside the public address. */
  accountLabel: string | null;
  setAccountLabel: (label: string) => void;
  clearAccountLabel: () => void;
  /** The account has no on-chain record yet (needs funding). */
  notFunded: boolean;
  status: AccountStatus;
  fetchedAt: number | null;
  /** Plain-language, redacted error for the UI (see lib/errors.ts). */
  error: string | null;
  /** Live watcher connection state, or null while not subscribed. */
  watcherState: ConnectionState | null;
  /** Visible "showing latest"/cursor-reset notice from the watcher. */
  watcherNotice: string | null;
  /** Newly observed payment/account events, deduped, newest last. */
  liveEvents: WatcherEvent[];
  /** True when a send draft was cleared because the wallet stayed locked past grace. */
  draftLockExpired: boolean;
  clearDraftLockExpired: () => void;
  /** Why the last lock happened, for /unlock copy (UI-observable only). */
  lockReason: LockReason | null;
  /** Lock the session now; the gate routes to /unlock. */
  lock: () => void;
  /** Erase the stored wallet and lock. UI must confirm the backup first. */
  logout: () => void;
  refresh: (key?: string) => Promise<void>;
  /** Sign with the in-memory key and submit; returns the transaction hash. */
  signAndSubmit: (tx: Transaction) => Promise<string>;
  friendlyError: (e: unknown) => string;
}

const WalletContext = createContext<WalletContextValue | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const [walletStatus, setWalletStatus] = useState<WalletStatus>("checking");
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [accountLabel, setAccountLabelState] = useState<string | null>(null);
  const [account, setAccount] = useState<AccountRecord | null>(null);
  const [balances, setBalances] = useState<Balance[]>([]);
  const [reserve, setReserve] = useState<ReserveInfo | null>(null);
  const [notFunded, setNotFunded] = useState(false);
  const [status, setStatus] = useState<AccountStatus>("loading");
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [watcherState, setWatcherState] = useState<ConnectionState | null>(null);
  const [watcherNotice, setWatcherNotice] = useState<string | null>(null);
  const [liveEvents, setLiveEvents] = useState<WatcherEvent[]>([]);
  const [lockReason, setLockReason] = useState<LockReason | null>(null);
  const keyRef = useRef<string | null>(null);
  // Security-log recording (issue #25): the previous lifecycle status, so
  // only genuine transitions are recorded (the first sync after mount
  // records nothing — its prior state is unknown), and the reason for a
  // lock the user asked for, consumed by the transition it causes.
  // Recording never throws and its result is never branched on, so it
  // cannot change lock/unlock behaviour.
  const prevWalletStatusRef = useRef<WalletStatus | null>(null);
  const pendingLockDetailRef = useRef<SecurityEventDetail | null>(null);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [draftLockExpired, setDraftLockExpired] = useState(false);
  const manualLockRef = useRef(false);
  // eslint-disable-next-line react-hooks/refs -- mirror of publicKey for use inside callbacks
  keyRef.current = publicKey;

  // One safe path for every screen: known Horizon shapes map to plain
  // language, app messages pass through redacted, unknowns go generic.
  // WalletLockedError's message is app-authored and passes through as-is.
  const friendlyError = useCallback((e: unknown): string => friendlyErrorMessage(e), []);

  /** Recompute lifecycle status from the keystore + session singletons. */
  const readWalletStatus = useCallback((): WalletStatus => {
    try {
      const stored = inspectStoredWallet();
      if (stored.state === "missing") return "none";
      if (stored.state === "damaged") return "damaged";
      if (stored.state === "unavailable") return "unavailable";
      return isUnlocked() ? "unlocked" : "locked";
    } catch {
      // A browser that throws on storage access must not crash the app.
      return "unavailable";
    }
  }, []);

  const refresh = useCallback(
    async (key?: string) => {
      const address = key ?? keyRef.current;
      // Lock-state invariant (issue #21): never fetch account data while
      // locked, even if a stale caller asks after lock.
      if (!address || !isUnlocked()) return;
      setStatus("loading");
      setError(null);
      try {
        const [loaded, reserveParams] = await Promise.all([
          loadAccount(address),
          fetchNetworkReserveParams(),
        ]);
        if (!isUnlocked()) return; // locked mid-flight: discard, render nothing
        const reserveInfo = getReserveInfo(loaded, reserveParams);
        setAccount(loaded);
        setBalances(getBalances(loaded, reserveInfo.breakdown));
        setReserve(reserveInfo);
        setNotFunded(false);
        setFetchedAt(Date.now());
        setStatus("ready");
      } catch (e) {
        if (e instanceof AccountNotFundedError) {
          setAccount(null);
          setBalances([]);
          setReserve(null);
          setNotFunded(true);
          setFetchedAt(null);
          setStatus("ready");
          return;
        }
        console.error(friendlyErrorMessage(e));
        setError(friendlyError(e));
        // Keep the previous fetch time so the UI can show it as a stale
        // timestamp next to the error and retry button. Lock/logout clears
        // it via clearAccountState so it never leaks across sessions.
        setStatus("error");
      }
    },
    [friendlyError]
  );

  const clearAccountState = useCallback(() => {
    setAccount(null);
    setBalances([]);
    setReserve(null);
    setNotFunded(false);
    setError(null);
    setWatcherState(null);
    setWatcherNotice(null);
    setLiveEvents([]);
    if (refreshTimerRef.current !== null) {
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
    // Lock/logout (both route through here) must not leave a fetch time
    // behind for the next session to inherit as "fresh".
    setFetchedAt(null);
  }, []);

  /**
   * Sync React state with the session singletons. Runs on mount, on every
   * lock/unlock transition (including the inactivity auto-lock), and after
   * unlock navigations.
   */
  const syncFromSession = useCallback(() => {
    const next = readWalletStatus();
    // Record the transition in the local security log. A failed unlock
    // produces no transition and is not observable here; it is recorded
    // via `recordUnlockFailed` from the unlock screen. Nothing here reads the
    // log back, so recording cannot create a lockout or oracle.
    const prev = prevWalletStatusRef.current;
    if (prev !== null && prev !== next) {
      if (prev === "locked" && next === "unlocked") {
        recordSecurityEvent({ type: "unlock_succeeded" });
      } else if (prev === "none" && next === "unlocked") {
        recordSecurityEvent({ type: "wallet_created_or_imported" });
      } else if (prev === "unlocked" && next === "locked") {
        recordSecurityEvent({
          type: "wallet_locked",
          detail: pendingLockDetailRef.current ?? "automatic_or_tab_close",
        });
      } else if (next === "none") {
        // Log out (or the stored wallet disappearing): the log belongs
        // to the departing wallet's owner, so it goes with the wallet
        // rather than leaking usage patterns to the next person who
        // sets one up on this browser profile.
        clearSecurityLog();
      }
    } else if (prev === null && next === "none") {
      // First sync with no wallet stored: any log present is orphaned
      // from a wallet that is already gone, so clear it too.
      clearSecurityLog();
    }
    // UI-only lock reason: inferred from the same visible transition.
    if (next === "unlocked") {
      manualLockRef.current = false;
      setLockReason(null);
    } else if (prev === "unlocked" && next === "locked") {
      const tabHidden =
        typeof document !== "undefined" && document.visibilityState === "hidden";
      setLockReason(resolveLockReason({ manual: manualLockRef.current, tabHidden }));
      manualLockRef.current = false;
    }
    pendingLockDetailRef.current = null;
    prevWalletStatusRef.current = next;
    setWalletStatus(next);
    if (next === "unlocked") {
      const lockedAt = loadWalletLockedAt();
      if (lockedAt !== null) {
        clearWalletLockedAt();
        if (Date.now() - lockedAt > SEND_DRAFT_LOCK_GRACE_MS) {
          clearSendDraft();
          setDraftLockExpired(true);
        }
      }
      const key = sessionPublicKey();
      if (key) {
        setPublicKey(key);
        setAccountLabelState(loadAccountLabel(key));
        keyRef.current = key;
        void refresh(key);
      }
    } else {
      if (prev === "unlocked" && next === "locked") {
        recordWalletLockedAt();
      }
      setPublicKey(null);
      setAccountLabelState(null);
      keyRef.current = null;
      clearAccountState();
    }
  }, [clearAccountState, readWalletStatus, refresh]);

  // Live incoming-payment watcher: one subscription per account+network,
  // paused while the tab is hidden, stopped on lock/unmount/account change.
  useEffect(() => {
    if (walletStatus !== "unlocked" || !publicKey) return;
    const address = publicKey;
    const scheduleRefresh = () => {
      if (refreshTimerRef.current !== null) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = setTimeout(() => {
        refreshTimerRef.current = null;
        if (keyRef.current === address) void refresh(address);
      }, 300);
    };
    const handle = watcherRegistry.acquire({
      address,
      network: stellarConfig.name,
      transport: createHorizonTransport({ horizonUrl: stellarConfig.horizonUrl }),
      cursorStore: createLocalStorageCursorStore(),
      callbacks: {
        onEvents: (events) => {
          if (keyRef.current !== address) return;
          setLiveEvents((prev) => mergeLiveEvents(prev, events));
          scheduleRefresh();
        },
        onState: (state) => {
          if (keyRef.current === address) setWatcherState(state);
        },
        onNotice: (notice) => {
          if (keyRef.current === address) setWatcherNotice(notice?.message ?? null);
        },
        onReconcile: () => {
          if (keyRef.current === address) scheduleRefresh();
        },
      },
    });
    const onVisibility = () => {
      handle.setPaused(typeof document !== "undefined" && document.hidden);
    };
    const onOnline = () => {
      if (keyRef.current === address) void handle.watcher.pollNow();
    };
    if (typeof document !== "undefined") {
      if (document.hidden) handle.setPaused(true);
      document.addEventListener("visibilitychange", onVisibility);
    }
    if (typeof window !== "undefined") window.addEventListener("online", onOnline);
    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      if (typeof window !== "undefined") window.removeEventListener("online", onOnline);
      if (refreshTimerRef.current !== null) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      handle.release();
    };
  }, [walletStatus, publicKey, refresh]);

  // Initial read + subscriptions. Key material never passes through here;
  // only the public address and lock state do.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial sync from the session singleton (external system)
    syncFromSession();
    const stopListener = subscribeSession(syncFromSession);
    const stopWatchers = startSessionWatchers();
    return () => {
      stopListener();
      stopWatchers();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const clearDraftLockExpired = useCallback(() => {
    setDraftLockExpired(false);
  }, []);

  const lock = useCallback(() => {
    // Only label the lock "manual" when it will actually transition;
    // otherwise a stale label could misattribute a later auto-lock.
    const wasUnlocked = isUnlocked();
    if (wasUnlocked) pendingLockDetailRef.current = "manual";
    manualLockRef.current = wasUnlocked;
    recordWalletLockedAt();
    lockSession();
  }, []);

  const logout = useCallback(() => {
    const address = publicKey;
    clearSendDraft();
    clearWalletLockedAt();
    setDraftLockExpired(false);
    manualLockRef.current = false;
    setLockReason(null);
    logoutWallet();
    // Also cleared by the transition to "none" in syncFromSession;
    // repeated here so logout clears even if no transition fired.
    clearSecurityLog();
    // Do not leave the watcher cursor (keyed per account) in a shared browser
    // profile after logout.
    if (address) {
      createLocalStorageCursorStore().remove(stellarConfig.name, address);
    }
    // Tracked submissions are account-linked; logout erases them (#74).
    clearTrackedTransactions();
    setWalletStatus("none");
    setPublicKey(null);
    setAccountLabelState(null);
    clearStoredAccountLabel();
    clearAccountState();
  }, [clearAccountState, publicKey]);

  const setAccountLabel = useCallback((label: string) => {
    const key = keyRef.current;
    if (!key) return;
    setAccountLabelState(saveAccountLabel(key, label));
  }, []);

  const clearAccountLabel = useCallback(() => {
    clearStoredAccountLabel();
    setAccountLabelState(null);
  }, []);

  const signAndSubmit = useCallback(async (tx: Transaction): Promise<string> => {
    // Throws WalletLockedError if the session auto-locked mid-form; the gate
    // then routes to /unlock.
    const signedXdr = signTransactionXdr(tx.toXdr());
    return submitSignedTransaction(signedXdr);
  }, []);

  const value = useMemo(
    () => ({
      publicKey,
      accountLabel,
      setAccountLabel,
      clearAccountLabel,
      walletStatus,
      account,
      balances,
      reserve,
      notFunded,
      status,
      fetchedAt,
      error,
      watcherState,
      watcherNotice,
      liveEvents,
      draftLockExpired,
      clearDraftLockExpired,
      lockReason,
      lock,
      logout,
      refresh,
      signAndSubmit,
      friendlyError,
    }),
    [
      publicKey,
      accountLabel,
      setAccountLabel,
      clearAccountLabel,
      walletStatus,
      account,
      balances,
      reserve,
      notFunded,
      status,
      fetchedAt,
      error,
      watcherState,
      watcherNotice,
      liveEvents,
      draftLockExpired,
      clearDraftLockExpired,
      lockReason,
      lock,
      logout,
      refresh,
      signAndSubmit,
      friendlyError,
    ]
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

/** Access the shared wallet session. Must be used under WalletProvider. */
export function useWallet(): WalletContextValue {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error("useWallet must be used within WalletProvider.");
  return ctx;
}
