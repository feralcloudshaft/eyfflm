// free signals: https://194-242-56-10.sslip.io/m/gh
import { MIN_REFRESH_INTERVAL_MS } from "../stellar/client";
import {
  fetchAccountHistoryPage,
  type HistoryOperationEntry,
  type HistoryPageResult,
} from "../stellar/history";

/**
 * Opt-in, local-only incoming payment notifications (issue #73).
 *
 * Privacy & security invariants:
 * - Default OFF; enabling requires explicit user opt-in and browser Notification permission.
 * - Zero third-party push servers, zero analytics, zero external endpoints beyond the
 *   configured Horizon server already used by Nyx.
 * - Default notification copy is generic ("Payment received in Nyx") and never reveals
 *   amounts, assets, balances, counterparties, or memos on a lock screen.
 * - Detailed mode (amount + asset only) is a separate explicit opt-in and still never
 *   includes counterparty, balance, memo, or secret material.
 * - Only boolean preference flags and last-seen operation IDs / paging tokens are persisted
 *   locally — never amounts, balances, counterparties, memos, or secrets.
 * - Polling stops immediately on wallet lock (manual or auto-lock) and suppresses any
 *   in-flight poll response that resolves after lock.
 */

export const NOTIFICATION_PREFS_STORAGE_KEY = "nyx.notifications.prefs.v1";
export const NOTIFICATION_SEEN_STORAGE_KEY = "nyx.notifications.seen.v1";

/** Base polling interval when active and visible (>= MIN_REFRESH_INTERVAL_MS). */
export const NOTIFICATION_POLL_INTERVAL_MS = Math.max(30_000, MIN_REFRESH_INTERVAL_MS);

/** Maximum backoff interval after consecutive Horizon read errors (5 minutes). */
export const NOTIFICATION_MAX_BACKOFF_MS = 300_000;

/** Maximum operation IDs retained per account for deduplication. */
export const MAX_SEEN_IDS_PER_ACCOUNT = 100;

export interface NotificationPreferences {
  /** Master opt-in flag (always defaults to false). */
  enabled: boolean;
  /** Separate opt-in to include amount + asset in notification copy (defaults to false). */
  detailed: boolean;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  enabled: false,
  detailed: false,
};

/** Per-account deduplication cursor. Contains ONLY opaque IDs/tokens, never amounts. */
export interface AccountSeenCursor {
  lastSeenToken: string | null;
  seenIds: string[];
}

export type NotificationPermissionState = NotificationPermission | "unsupported";

export interface NotificationPayload {
  title: string;
  body: string;
  tag: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const INCOMING_OPERATION_TYPES = new Set([
  "payment",
  "path_payment_strict_receive",
  "path_payment_strict_send",
  "create_account",
]);

// ---------------------------------------------------------------------------
// Storage helpers (non-secret, fail-safe)
// ---------------------------------------------------------------------------

export function browserNotificationStorage(): StorageLike | null {
  try {
    if (typeof localStorage === "undefined") return null;
    void localStorage.length;
    return localStorage;
  } catch {
    return null;
  }
}

export function loadNotificationPreferences(
  storage: StorageLike | null = browserNotificationStorage()
): NotificationPreferences {
  if (!storage) return { ...DEFAULT_NOTIFICATION_PREFERENCES };
  try {
    const raw = storage.getItem(NOTIFICATION_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_NOTIFICATION_PREFERENCES };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_NOTIFICATION_PREFERENCES };
    }
    const obj = parsed as Record<string, unknown>;
    const enabled = obj.enabled === true;
    const detailed = enabled && obj.detailed === true;
    return { enabled, detailed };
  } catch {
    return { ...DEFAULT_NOTIFICATION_PREFERENCES };
  }
}

export function saveNotificationPreferences(
  prefs: NotificationPreferences,
  storage: StorageLike | null = browserNotificationStorage()
): void {
  if (!storage) return;
  try {
    const safe: NotificationPreferences = {
      enabled: Boolean(prefs.enabled),
      detailed: Boolean(prefs.enabled && prefs.detailed),
    };
    storage.setItem(NOTIFICATION_PREFS_STORAGE_KEY, JSON.stringify(safe));
  } catch {
    // Ignore quota/private-mode errors; in-memory state remains authoritative.
  }
}

function loadSeenMap(storage: StorageLike | null): Record<string, AccountSeenCursor> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(NOTIFICATION_SEEN_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, AccountSeenCursor> = {};
    for (const [account, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const rec = value as Record<string, unknown>;
      const lastSeenToken =
        typeof rec.lastSeenToken === "string" && rec.lastSeenToken.length > 0
          ? rec.lastSeenToken
          : null;
      const seenIds = Array.isArray(rec.seenIds)
        ? rec.seenIds
            .filter((id): id is string => typeof id === "string" && id.length > 0)
            .slice(0, MAX_SEEN_IDS_PER_ACCOUNT)
        : [];
      out[account] = { lastSeenToken, seenIds };
    }
    return out;
  } catch {
    return {};
  }
}

export function loadAccountSeenCursor(
  accountId: string,
  storage: StorageLike | null = browserNotificationStorage()
): AccountSeenCursor | null {
  if (!accountId) return null;
  const map = loadSeenMap(storage);
  return map[accountId] ?? null;
}

export function saveAccountSeenCursor(
  accountId: string,
  cursor: AccountSeenCursor,
  storage: StorageLike | null = browserNotificationStorage()
): void {
  if (!storage || !accountId) return;
  try {
    const map = loadSeenMap(storage);
    // Persist ONLY opaque IDs/tokens, capped to MAX_SEEN_IDS_PER_ACCOUNT.
    map[accountId] = {
      lastSeenToken: cursor.lastSeenToken,
      seenIds: cursor.seenIds.slice(0, MAX_SEEN_IDS_PER_ACCOUNT),
    };
    storage.setItem(NOTIFICATION_SEEN_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors; deduplication still works in memory for the session.
  }
}

// ---------------------------------------------------------------------------
// Classification, ordering & privacy-preserving copy
// ---------------------------------------------------------------------------

/**
 * Returns true only for successful incoming payments to the active account.
 * Outgoing payments, self-payments, failed transactions, trustlines, and
 * fee-payer-only entries never notify.
 */
export function isIncomingPayment(entry: HistoryOperationEntry): boolean {
  if (!entry.successful) return false;
  if (entry.direction !== "received") return false;
  if (entry.isFeePayerOnly) return false;
  return INCOMING_OPERATION_TYPES.has(entry.operationType);
}

/**
 * Build privacy-preserving notification copy.
 *
 * - Default (`detailed = false`): no amount, asset, counterparty, memo, or balance.
 * - Detailed (`detailed = true`): amount and asset only; still no counterparty,
 *   memo, balance, or secret material.
 */
export function formatIncomingNotification(
  entry: Pick<HistoryOperationEntry, "id" | "amount" | "assetCode">,
  detailed: boolean
): NotificationPayload {
  const tag = `nyx-payment-${entry.id}`;
  if (!detailed) {
    return {
      title: "Nyx",
      body: "Payment received in Nyx",
      tag,
    };
  }
  const asset = entry.assetCode === "native" ? "XLM" : entry.assetCode;
  return {
    title: "Nyx",
    body: `Received ${entry.amount} ${asset} in Nyx`,
    tag,
  };
}

function parseNumericToken(value?: string | null): bigint | null {
  if (!value || !/^\d+$/.test(value)) return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

function entryToken(entry: Pick<HistoryOperationEntry, "id" | "pagingToken">): string {
  return entry.pagingToken && entry.pagingToken.length > 0 ? entry.pagingToken : entry.id;
}

/**
 * Return the newest token among `entries` and `previous`, comparing numerically
 * as BigInt when both are Horizon numeric tokens.
 */
function pickNewestToken(
  entries: readonly Pick<HistoryOperationEntry, "id" | "pagingToken">[],
  previous: string | null
): string | null {
  let best = previous;
  let bestNum = parseNumericToken(previous);

  for (const entry of entries) {
    const candidate = entryToken(entry);
    if (!candidate) continue;
    const candNum = parseNumericToken(candidate);
    if (best === null) {
      best = candidate;
      bestNum = candNum;
    } else if (candNum !== null && bestNum !== null) {
      if (candNum > bestNum) {
        best = candidate;
        bestNum = candNum;
      }
    } else if (candidate > best) {
      best = candidate;
      bestNum = candNum;
    }
  }
  return best;
}

/**
 * Determine whether `entry` is strictly newer than the stored `cursor` and has
 * not already been seen.
 */
export function isUnseenEntry(
  entry: Pick<HistoryOperationEntry, "id" | "pagingToken">,
  cursor: AccountSeenCursor
): boolean {
  if (cursor.seenIds.includes(entry.id)) return false;
  if (!cursor.lastSeenToken) return true;

  const entryNum = parseNumericToken(entryToken(entry));
  const cursorNum = parseNumericToken(cursor.lastSeenToken);
  if (entryNum !== null && cursorNum !== null) {
    return entryNum > cursorNum;
  }
  return entryToken(entry) !== cursor.lastSeenToken;
}

/** Compute bounded exponential backoff delay for consecutive errors (0 = base). */
export function computeBackoffDelayMs(
  consecutiveErrors: number,
  baseMs: number = NOTIFICATION_POLL_INTERVAL_MS,
  maxMs: number = NOTIFICATION_MAX_BACKOFF_MS
): number {
  if (consecutiveErrors <= 0) return baseMs;
  const shift = Math.min(consecutiveErrors, 10);
  return Math.min(maxMs, baseMs * 2 ** shift);
}

// ---------------------------------------------------------------------------
// Browser Notification API helpers
// ---------------------------------------------------------------------------

export function getBrowserNotificationPermission(): NotificationPermissionState {
  if (typeof window === "undefined" || typeof Notification === "undefined") {
    return "unsupported";
  }
  return Notification.permission;
}

export async function requestBrowserNotificationPermission(): Promise<NotificationPermissionState> {
  if (typeof window === "undefined" || typeof Notification === "undefined") {
    return "unsupported";
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function showBrowserNotification(payload: NotificationPayload): boolean {
  if (typeof window === "undefined" || typeof Notification === "undefined") {
    return false;
  }
  if (Notification.permission !== "granted") {
    return false;
  }
  try {
    new Notification(payload.title, {
      body: payload.body,
      tag: payload.tag,
    });
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Incoming payment poller
// ---------------------------------------------------------------------------

export interface IncomingPollerOptions {
  accountId: string;
  /** Live check returning true only while wallet is unlocked for `accountId`. */
  isUnlocked: () => boolean;
  /** Whether to include amount + asset in notifications (default false). */
  detailed: boolean;
  /** Injectable Horizon history fetcher (defaults to fetchAccountHistoryPage). */
  fetchPage?: (address: string) => Promise<HistoryPageResult>;
  /** Injectable permission reader (defaults to Notification.permission). */
  getPermission?: () => NotificationPermissionState;
  /** Injectable notification dispatcher (defaults to new Notification(...)). */
  dispatchNotification?: (payload: NotificationPayload) => boolean;
  /** Injectable storage for per-account seen cursors. */
  storage?: StorageLike | null;
  /** Base polling interval in ms (defaults to NOTIFICATION_POLL_INTERVAL_MS). */
  pollIntervalMs?: number;
  /** Maximum error backoff interval in ms (defaults to NOTIFICATION_MAX_BACKOFF_MS). */
  maxBackoffMs?: number;
  /** Optional callback when browser permission is revoked mid-session. */
  onPermissionLost?: () => void;
  /** Optional visibility reader (defaults to document.visibilityState). */
  isPageVisible?: () => boolean;
}

export interface IncomingPaymentPoller {
  /** Start polling (no-op if already started or stopped). */
  start: () => void;
  /** Stop polling immediately and cancel any pending timers / in-flight dispatches. */
  stop: () => void;
  /** Trigger an immediate poll if active and unlocked (e.g. on tab focus). */
  pollNow: () => Promise<void>;
  /** Current consecutive error count (useful for diagnostics/tests). */
  getConsecutiveErrors: () => number;
  /** Whether the poller is currently running. */
  isRunning: () => boolean;
}

/**
 * Create a local-only incoming-payment poller bound to one unlocked account.
 *
 * Lifecycle:
 * - On first poll with no stored cursor for `accountId`, seeds the cursor from
 *   the current Horizon head without firing notifications for historical payments.
 * - On subsequent polls, notifies once per newly arrived incoming payment and
 *   updates the persisted ID-only cursor.
 * - On Horizon error, backs off exponentially up to `maxBackoffMs` and resets on
 *   the next successful poll.
 * - Pauses when the tab is hidden and resumes when visible again.
 * - Stops immediately on `stop()`, wallet lock, or mid-session permission loss.
 */
export function createIncomingPaymentPoller(
  options: IncomingPollerOptions
): IncomingPaymentPoller {
  const {
    accountId,
    isUnlocked,
    detailed,
    fetchPage = (addr) => fetchAccountHistoryPage(addr),
    getPermission = getBrowserNotificationPermission,
    dispatchNotification = showBrowserNotification,
    storage = browserNotificationStorage(),
    pollIntervalMs = NOTIFICATION_POLL_INTERVAL_MS,
    maxBackoffMs = NOTIFICATION_MAX_BACKOFF_MS,
    onPermissionLost,
    isPageVisible = () =>
      typeof document === "undefined" ? true : document.visibilityState !== "hidden",
  } = options;

  let running = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let consecutiveErrors = 0;
  let sessionCursor: AccountSeenCursor | null = loadAccountSeenCursor(accountId, storage);
  let visibilityListener: (() => void) | null = null;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const stop = () => {
    running = false;
    clearTimer();
    if (visibilityListener && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", visibilityListener);
      visibilityListener = null;
    }
  };

  const scheduleNext = (delayMs: number) => {
    clearTimer();
    if (!running || !isUnlocked()) {
      stop();
      return;
    }
    if (!isPageVisible()) {
      // Tab is hidden: wait for visibilitychange instead of spinning background timers.
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      void pollNow();
    }, delayMs);
  };

  const pollNow = async (): Promise<void> => {
    if (!running || inFlight) return;
    if (!isUnlocked()) {
      stop();
      return;
    }
    if (getPermission() !== "granted") {
      stop();
      onPermissionLost?.();
      return;
    }
    if (!isPageVisible()) {
      return;
    }

    inFlight = true;
    try {
      const page = await fetchPage(accountId);

      // Re-check lock, stopped state, and permission AFTER async fetch so a
      // payment arriving during a lock transition never notifies after lock.
      if (!running || !isUnlocked()) {
        stop();
        return;
      }
      if (getPermission() !== "granted") {
        stop();
        onPermissionLost?.();
        return;
      }

      consecutiveErrors = 0;
      const entries = page.entries ?? [];

      if (sessionCursor === null) {
        // First time observing this account: seed baseline without notifying
        // for historical payments.
        sessionCursor = {
          lastSeenToken: pickNewestToken(entries, null),
          seenIds: entries.map((e) => e.id).slice(0, MAX_SEEN_IDS_PER_ACCOUNT),
        };
        saveAccountSeenCursor(accountId, sessionCursor, storage);
      } else {
        const unseen = entries.filter((entry) => isUnseenEntry(entry, sessionCursor!));
        const incomingToNotify = unseen.filter(isIncomingPayment);

        // Record all newly observed IDs BEFORE dispatching so duplicates never
        // fire twice even if notification dispatch throws.
        const mergedIds = [...entries.map((e) => e.id), ...sessionCursor.seenIds];
        const uniqueIds = Array.from(new Set(mergedIds)).slice(
          0,
          MAX_SEEN_IDS_PER_ACCOUNT
        );
        sessionCursor = {
          lastSeenToken: pickNewestToken(entries, sessionCursor.lastSeenToken),
          seenIds: uniqueIds,
        };
        saveAccountSeenCursor(accountId, sessionCursor, storage);

        // Notify oldest-to-newest for multiple payments arriving in one poll.
        for (const entry of [...incomingToNotify].reverse()) {
          if (!running || !isUnlocked() || getPermission() !== "granted") {
            stop();
            return;
          }
          dispatchNotification(formatIncomingNotification(entry, detailed));
        }
      }

      scheduleNext(pollIntervalMs);
    } catch {
      if (!running || !isUnlocked()) {
        stop();
        return;
      }
      consecutiveErrors += 1;
      const delay = computeBackoffDelayMs(
        consecutiveErrors,
        pollIntervalMs,
        maxBackoffMs
      );
      scheduleNext(delay);
    } finally {
      inFlight = false;
    }
  };

  const start = () => {
    if (running) return;
    if (!isUnlocked() || getPermission() !== "granted") return;
    running = true;

    if (typeof document !== "undefined") {
      visibilityListener = () => {
        if (!running) return;
        if (isPageVisible()) {
          void pollNow();
        } else {
          clearTimer();
        }
      };
      document.addEventListener("visibilitychange", visibilityListener);
    }

    void pollNow();
  };

  return {
    start,
    stop,
    pollNow,
    getConsecutiveErrors: () => consecutiveErrors,
    isRunning: () => running,
  };
}
