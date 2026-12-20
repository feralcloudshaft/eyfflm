import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  computeBackoffDelayMs,
  createIncomingPaymentPoller,
  DEFAULT_NOTIFICATION_PREFERENCES,
  formatIncomingNotification,
  isIncomingPayment,
  loadNotificationPreferences,
  NOTIFICATION_PREFS_STORAGE_KEY,
  NOTIFICATION_SEEN_STORAGE_KEY,
  saveNotificationPreferences,
  type NotificationPayload,
  type NotificationPermissionState,
  type StorageLike,
} from "../lib/notifications/incoming";
import type { HistoryOperationEntry, HistoryPageResult } from "../lib/stellar/history";

class MemoryStorage implements StorageLike {
  readonly map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.has(k) ? this.map.get(k)! : null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, String(v));
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

const ACCOUNT_A = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const ACCOUNT_B = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const SENDER = "GDEXAMPLE11111111111111111111111111111111111111111111111";

function makeEntry(
  overrides: Partial<HistoryOperationEntry> = {}
): HistoryOperationEntry {
  return {
    id: "100",
    pagingToken: "100",
    hash: "hash-100",
    operationType: "payment",
    direction: "received",
    assetCode: "native",
    amount: "42.5000000",
    counterparty: SENDER,
    createdAt: "2026-12-21T10:00:00Z",
    memo: "Secret memo content",
    memoType: "text",
    successful: true,
    ...overrides,
  };
}

describe("lib/notifications/incoming", () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    vi.useFakeTimers();
    storage = new MemoryStorage();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("defaults to disabled with detailed mode off, and fails safe on corrupted storage", () => {
    expect(loadNotificationPreferences(storage)).toEqual(
      DEFAULT_NOTIFICATION_PREFERENCES
    );
    expect(loadNotificationPreferences(storage)).toEqual({
      enabled: false,
      detailed: false,
    });

    storage.setItem(NOTIFICATION_PREFS_STORAGE_KEY, "{not-json");
    expect(loadNotificationPreferences(storage)).toEqual({
      enabled: false,
      detailed: false,
    });

    // Disabling forces detailed back to false
    saveNotificationPreferences({ enabled: false, detailed: true }, storage);
    expect(loadNotificationPreferences(storage)).toEqual({
      enabled: false,
      detailed: false,
    });
  });

  it("classifies only successful incoming payments, excluding outgoing, self, failed, and trustlines", () => {
    expect(isIncomingPayment(makeEntry())).toBe(true);
    expect(isIncomingPayment(makeEntry({ operationType: "create_account" }))).toBe(true);
    expect(
      isIncomingPayment(makeEntry({ operationType: "path_payment_strict_send" }))
    ).toBe(true);
    expect(isIncomingPayment(makeEntry({ direction: "sent" }))).toBe(false);
    expect(isIncomingPayment(makeEntry({ direction: "self" }))).toBe(false);
    expect(isIncomingPayment(makeEntry({ direction: "other" }))).toBe(false);
    expect(isIncomingPayment(makeEntry({ successful: false }))).toBe(false);
    expect(isIncomingPayment(makeEntry({ isFeePayerOnly: true }))).toBe(false);
    expect(isIncomingPayment(makeEntry({ operationType: "change_trust" }))).toBe(false);
  });

  it("produces privacy-preserving default copy and amount/asset-only detailed copy", () => {
    const entry = makeEntry({
      id: "555",
      amount: "123.45",
      assetCode: "USDC",
      counterparty: SENDER,
      memo: "Private note",
    });

    const generic = formatIncomingNotification(entry, false);
    expect(generic.title).toBe("Nyx");
    expect(generic.body).toBe("Payment received in Nyx");
    expect(generic.body).not.toContain("123.45");
    expect(generic.body).not.toContain("USDC");
    expect(generic.body).not.toContain(SENDER);
    expect(generic.body).not.toContain("Private note");

    const detailed = formatIncomingNotification(entry, true);
    expect(detailed.title).toBe("Nyx");
    expect(detailed.body).toBe("Received 123.45 USDC in Nyx");
    expect(detailed.body).not.toContain(SENDER);
    expect(detailed.body).not.toContain("Private note");

    const nativeDetailed = formatIncomingNotification(
      makeEntry({ assetCode: "native", amount: "10" }),
      true
    );
    expect(nativeDetailed.body).toBe("Received 10 XLM in Nyx");
  });

  it("seeds baseline without notifying old history, then notifies once per new incoming payment", async () => {
    const dispatched: NotificationPayload[] = [];
    const fetchPage = vi
      .fn<(_addr: string) => Promise<HistoryPageResult>>()
      // First poll (baseline): historical payment 100 must NOT notify
      .mockResolvedValueOnce({
        entries: [makeEntry({ id: "100", pagingToken: "100" })],
        nextCursor: null,
      })
      // Second poll: two new incoming payments (101, 102) + one outgoing (103) + one self (104)
      .mockResolvedValueOnce({
        entries: [
          makeEntry({ id: "104", pagingToken: "104", direction: "self" }),
          makeEntry({ id: "103", pagingToken: "103", direction: "sent" }),
          makeEntry({ id: "102", pagingToken: "102", amount: "20", assetCode: "USDC" }),
          makeEntry({ id: "101", pagingToken: "101", amount: "5", assetCode: "native" }),
          makeEntry({ id: "100", pagingToken: "100" }),
        ],
        nextCursor: null,
      })
      // Third poll (duplicate response): must NOT re-notify
      .mockResolvedValueOnce({
        entries: [
          makeEntry({ id: "102", pagingToken: "102", amount: "20", assetCode: "USDC" }),
          makeEntry({ id: "101", pagingToken: "101", amount: "5", assetCode: "native" }),
        ],
        nextCursor: null,
      });

    const poller = createIncomingPaymentPoller({
      accountId: ACCOUNT_A,
      isUnlocked: () => true,
      detailed: false,
      fetchPage,
      getPermission: () => "granted",
      dispatchNotification: (p) => {
        dispatched.push(p);
        return true;
      },
      storage,
      pollIntervalMs: 10_000,
      isPageVisible: () => true,
    });

    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(dispatched).toHaveLength(0);

    // Second poll after 10s
    await vi.advanceTimersByTimeAsync(10_000);
    expect(dispatched).toHaveLength(2);
    expect(dispatched.map((n) => n.tag)).toEqual(["nyx-payment-101", "nyx-payment-102"]);
    expect(dispatched[0].body).toBe("Payment received in Nyx");

    // Third poll after another 10s -> duplicates suppressed
    await vi.advanceTimersByTimeAsync(10_000);
    expect(dispatched).toHaveLength(2);

    // Persisted storage holds ONLY ids/tokens — never amounts, assets, counterparties, or memos
    const rawSeen = storage.getItem(NOTIFICATION_SEEN_STORAGE_KEY) ?? "";
    expect(rawSeen).toContain("104");
    expect(rawSeen).not.toContain("42.5000000");
    expect(rawSeen).not.toContain("USDC");
    expect(rawSeen).not.toContain(SENDER);
    expect(rawSeen).not.toContain("Secret memo content");

    poller.stop();

    // Simulated reconnect / refresh with a new poller instance: must not re-notify
    const fetchReconnect = vi
      .fn<(_addr: string) => Promise<HistoryPageResult>>()
      .mockResolvedValue({
        entries: [
          makeEntry({ id: "102", pagingToken: "102" }),
          makeEntry({ id: "101", pagingToken: "101" }),
        ],
        nextCursor: null,
      });
    const poller2 = createIncomingPaymentPoller({
      accountId: ACCOUNT_A,
      isUnlocked: () => true,
      detailed: false,
      fetchPage: fetchReconnect,
      getPermission: () => "granted",
      dispatchNotification: (p) => {
        dispatched.push(p);
        return true;
      },
      storage,
      pollIntervalMs: 10_000,
      isPageVisible: () => true,
    });
    poller2.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(dispatched).toHaveLength(2);
    poller2.stop();
  });

  it("stops immediately on lock and suppresses notifications for payments arriving during lock transition", async () => {
    let unlocked = true;
    const dispatched: NotificationPayload[] = [];
    let resolveInFlight: (page: HistoryPageResult) => void = () => {};

    const fetchPage = vi
      .fn<(_addr: string) => Promise<HistoryPageResult>>()
      .mockResolvedValueOnce({
        entries: [makeEntry({ id: "100", pagingToken: "100" })],
        nextCursor: null,
      })
      .mockImplementationOnce(
        () =>
          new Promise<HistoryPageResult>((resolve) => {
            resolveInFlight = resolve;
          })
      );

    const poller = createIncomingPaymentPoller({
      accountId: ACCOUNT_A,
      isUnlocked: () => unlocked,
      detailed: true,
      fetchPage,
      getPermission: () => "granted",
      dispatchNotification: (p) => {
        dispatched.push(p);
        return true;
      },
      storage,
      pollIntervalMs: 10_000,
      isPageVisible: () => true,
    });

    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchPage).toHaveBeenCalledTimes(1);

    // Advance to second poll; fetch is now in flight
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchPage).toHaveBeenCalledTimes(2);

    // Wallet auto-locks while fetch is in flight
    unlocked = false;
    resolveInFlight({
      entries: [makeEntry({ id: "200", pagingToken: "200", amount: "99" })],
      nextCursor: null,
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(dispatched).toHaveLength(0);
    expect(poller.isRunning()).toBe(false);

    // No further polls occur after lock
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it("backs off exponentially on Horizon errors and resets on recovery", async () => {
    expect(computeBackoffDelayMs(0, 10_000, 80_000)).toBe(10_000);
    expect(computeBackoffDelayMs(1, 10_000, 80_000)).toBe(20_000);
    expect(computeBackoffDelayMs(2, 10_000, 80_000)).toBe(40_000);
    expect(computeBackoffDelayMs(3, 10_000, 80_000)).toBe(80_000);
    expect(computeBackoffDelayMs(4, 10_000, 80_000)).toBe(80_000);

    const fetchPage = vi
      .fn<(_addr: string) => Promise<HistoryPageResult>>()
      .mockRejectedValueOnce(new Error("503 horizon down"))
      .mockRejectedValueOnce(new Error("429 rate limited"))
      .mockResolvedValue({ entries: [], nextCursor: null });

    const poller = createIncomingPaymentPoller({
      accountId: ACCOUNT_A,
      isUnlocked: () => true,
      detailed: false,
      fetchPage,
      getPermission: () => "granted",
      dispatchNotification: () => true,
      storage,
      pollIntervalMs: 10_000,
      maxBackoffMs: 80_000,
      isPageVisible: () => true,
    });

    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(poller.getConsecutiveErrors()).toBe(1);

    // At 10s it should NOT have retried yet (backoff is 20s)
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchPage).toHaveBeenCalledTimes(1);

    // At 20s second attempt runs and fails -> backoff 40s
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(poller.getConsecutiveErrors()).toBe(2);

    // At +39s still waiting
    await vi.advanceTimersByTimeAsync(39_000);
    expect(fetchPage).toHaveBeenCalledTimes(2);

    // At +40s third attempt succeeds -> errors reset to 0, next poll in 10s
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchPage).toHaveBeenCalledTimes(3);
    expect(poller.getConsecutiveErrors()).toBe(0);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchPage).toHaveBeenCalledTimes(4);

    poller.stop();
  });

  it("stops and invokes onPermissionLost when browser permission is revoked mid-session", async () => {
    let permission: NotificationPermissionState = "granted";
    const onPermissionLost = vi.fn();
    const dispatched: NotificationPayload[] = [];
    const fetchPage = vi
      .fn<(_addr: string) => Promise<HistoryPageResult>>()
      .mockResolvedValue({
        entries: [makeEntry({ id: "100", pagingToken: "100" })],
        nextCursor: null,
      });

    const poller = createIncomingPaymentPoller({
      accountId: ACCOUNT_A,
      isUnlocked: () => true,
      detailed: false,
      fetchPage,
      getPermission: () => permission,
      dispatchNotification: (p) => {
        dispatched.push(p);
        return true;
      },
      storage,
      pollIntervalMs: 10_000,
      onPermissionLost,
      isPageVisible: () => true,
    });

    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(poller.isRunning()).toBe(true);

    permission = "denied";
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onPermissionLost).toHaveBeenCalledTimes(1);
    expect(poller.isRunning()).toBe(false);
    expect(dispatched).toHaveLength(0);
  });

  it("isolates last-seen cursors across different accounts", async () => {
    const dispatched: NotificationPayload[] = [];

    const pollerA = createIncomingPaymentPoller({
      accountId: ACCOUNT_A,
      isUnlocked: () => true,
      detailed: false,
      fetchPage: async () => ({
        entries: [makeEntry({ id: "500", pagingToken: "500" })],
        nextCursor: null,
      }),
      getPermission: () => "granted",
      dispatchNotification: (p) => {
        dispatched.push(p);
        return true;
      },
      storage,
      pollIntervalMs: 10_000,
      isPageVisible: () => true,
    });
    pollerA.start();
    await vi.advanceTimersByTimeAsync(0);
    pollerA.stop();

    // Account B has its own independent baseline (token 10 < 500) and then receives 11
    const fetchB = vi
      .fn<(_addr: string) => Promise<HistoryPageResult>>()
      .mockResolvedValueOnce({
        entries: [makeEntry({ id: "10", pagingToken: "10" })],
        nextCursor: null,
      })
      .mockResolvedValueOnce({
        entries: [
          makeEntry({ id: "11", pagingToken: "11" }),
          makeEntry({ id: "10", pagingToken: "10" }),
        ],
        nextCursor: null,
      });

    const pollerB = createIncomingPaymentPoller({
      accountId: ACCOUNT_B,
      isUnlocked: () => true,
      detailed: false,
      fetchPage: fetchB,
      getPermission: () => "granted",
      dispatchNotification: (p) => {
        dispatched.push(p);
        return true;
      },
      storage,
      pollIntervalMs: 10_000,
      isPageVisible: () => true,
    });
    pollerB.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(dispatched).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].tag).toBe("nyx-payment-11");
    pollerB.stop();
  });

  it("pauses polling while the tab is hidden", async () => {
    let visible = true;
    const fetchPage = vi
      .fn<(_addr: string) => Promise<HistoryPageResult>>()
      .mockResolvedValue({ entries: [], nextCursor: null });

    const poller = createIncomingPaymentPoller({
      accountId: ACCOUNT_A,
      isUnlocked: () => true,
      detailed: false,
      fetchPage,
      getPermission: () => "granted",
      dispatchNotification: () => true,
      storage,
      pollIntervalMs: 10_000,
      isPageVisible: () => visible,
    });

    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchPage).toHaveBeenCalledTimes(1);

    // Hide tab before next timer fires
    visible = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchPage).toHaveBeenCalledTimes(1);

    poller.stop();
  });
});
