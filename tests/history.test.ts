import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockOpsCall, mockTxCall, mockOpsBuilder } = vi.hoisted(() => ({
  mockOpsCall: vi.fn(),
  mockTxCall: vi.fn(),
  mockOpsBuilder: {} as Record<string, unknown>,
}));

Object.assign(mockOpsBuilder, {
  forAccount: vi.fn(() => mockOpsBuilder),
  limit: vi.fn(() => mockOpsBuilder),
  order: vi.fn(() => mockOpsBuilder),
  cursor: vi.fn(() => mockOpsBuilder),
  call: mockOpsCall,
});

vi.mock("../lib/stellar/client", () => ({
  horizon: {
    operations: () => mockOpsBuilder,
    transactions: () => ({
      transaction: (hash: string) => ({ call: () => mockTxCall(hash) }),
    }),
  },
  withTimeout: (promise: Promise<unknown>) => promise,
  MIN_REFRESH_INTERVAL_MS: 10_000,
  HORIZON_TIMEOUT_MS: 15_000,
}));

import {
  appendHistoryPage,
  deduplicateHistoryEntries,
  extractNextCursor,
  fetchAccountHistoryPage,
  reconcileHistoryRefresh,
  type HistoryOperationEntry,
  type RawOperationRecord,
} from "../lib/stellar/history";

const ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const OTHER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

function makeEntry(
  id: string,
  pagingToken: string,
  createdAt: string,
  overrides: Partial<HistoryOperationEntry> = {}
): HistoryOperationEntry {
  return {
    id,
    pagingToken,
    hash: `hash-${id}`,
    operationType: "payment",
    direction: "received",
    assetCode: "native",
    amount: "10.0000000",
    counterparty: OTHER,
    createdAt,
    successful: true,
    ...overrides,
  };
}

function makeRawPayment(
  id: string,
  pagingToken: string,
  createdAt: string
): RawOperationRecord {
  return {
    id,
    paging_token: pagingToken,
    type: "payment",
    transaction_hash: `tx-${id}`,
    transaction_successful: true,
    created_at: createdAt,
    from: OTHER,
    to: ACCOUNT,
    asset_type: "native",
    amount: "5.0000000",
  };
}

describe("history pagination and reconciliation helpers", () => {
  it("deduplicates overlapping IDs and enforces strict descending order including same-second txs", () => {
    const a = makeEntry("100", "100", "2026-12-20T12:00:00Z");
    const b = makeEntry("101", "101", "2026-12-20T12:00:00Z");
    const bUpdated = makeEntry("101", "101", "2026-12-20T12:00:00Z", { memo: "updated" });
    const c = makeEntry("99", "99", "2026-12-20T11:59:59Z");

    const result = deduplicateHistoryEntries([c, a, b, bUpdated]);
    expect(result.map((e) => e.id)).toEqual(["101", "100", "99"]);
    expect(result[0].memo).toBe("updated");
  });

  it("appends older pages without duplicating overlapping entries", () => {
    const page1 = [
      makeEntry("30", "30", "2026-12-20T12:03:00Z"),
      makeEntry("20", "20", "2026-12-20T12:02:00Z"),
    ];
    const page2WithOverlap = [
      makeEntry("20", "20", "2026-12-20T12:02:00Z"),
      makeEntry("10", "10", "2026-12-20T12:01:00Z"),
    ];

    const merged = appendHistoryPage(page1, page2WithOverlap);
    expect(merged.map((e) => e.id)).toEqual(["30", "20", "10"]);
  });

  it("reconciles refreshed head by prepending new items once and keeping loaded older pages", () => {
    const loadedTwoPages = [
      makeEntry("30", "30", "2026-12-20T12:03:00Z"),
      makeEntry("20", "20", "2026-12-20T12:02:00Z"),
      makeEntry("10", "10", "2026-12-20T12:01:00Z"),
    ];
    const freshHead = [
      makeEntry("40", "40", "2026-12-20T12:04:00Z"),
      makeEntry("30", "30", "2026-12-20T12:03:00Z"),
    ];

    const { entries, addedCount } = reconcileHistoryRefresh(loadedTwoPages, freshHead);
    expect(addedCount).toBe(1);
    expect(entries.map((e) => e.id)).toEqual(["40", "30", "20", "10"]);
  });

  it("extracts cursor from next href or full page fallback and stops on short/empty/stalled pages", () => {
    expect(
      extractNextCursor([{ paging_token: "10" }], "https://h/ops?cursor=10&limit=2", 2)
    ).toBe("10");
    // Short page with no _links -> end of history
    expect(extractNextCursor([{ paging_token: "10" }], undefined, 2)).toBeNull();
    // Exact full page with no _links -> last paging_token
    expect(
      extractNextCursor([{ paging_token: "20" }, { paging_token: "10" }], undefined, 2)
    ).toBe("10");
    // Stalled cursor (same as previous) -> null to prevent infinite loop
    expect(
      extractNextCursor([{ paging_token: "10" }], "https://h/ops?cursor=10", 1, "10")
    ).toBeNull();
    // Empty page -> null
    expect(extractNextCursor([], undefined, 20)).toBeNull();
  });
});

describe("fetchAccountHistoryPage (mocked Horizon)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTxCall.mockResolvedValue({
      memo_type: "text",
      memo: "invoice-42",
      fee_charged: "100",
      ledger_attr: 123456,
      result_codes: { transaction: "tx_success" },
    });
  });

  it("fetches first page, then successive page via cursor until nextCursor is null", async () => {
    mockOpsCall
      .mockResolvedValueOnce({
        records: [
          makeRawPayment("200", "200", "2026-12-20T12:02:00Z"),
          makeRawPayment("199", "199", "2026-12-20T12:01:00Z"),
        ],
        _links: { next: { href: "https://horizon-testnet.stellar.org/ops?cursor=199" } },
      })
      .mockResolvedValueOnce({
        records: [makeRawPayment("198", "198", "2026-12-20T12:00:00Z")],
      });

    const page1 = await fetchAccountHistoryPage(ACCOUNT, undefined, { limit: 2 });
    expect(page1.entries.map((e) => e.id)).toEqual(["200", "199"]);
    expect(page1.nextCursor).toBe("199");
    expect(page1.entries[0].memo).toBe("invoice-42");
    expect(page1.entries[0].memoType).toBe("text");
    expect(page1.entries[0].ledger).toBe(123456);

    const page2 = await fetchAccountHistoryPage(ACCOUNT, page1.nextCursor!, { limit: 2 });
    expect(mockOpsBuilder.cursor).toHaveBeenCalledWith("199");
    expect(page2.entries.map((e) => e.id)).toEqual(["198"]);
    expect(page2.nextCursor).toBeNull();
  });

  it("returns empty accountNotFound result on Horizon 404 (unfunded account)", async () => {
    mockOpsCall.mockRejectedValueOnce({ response: { status: 404 } });
    const res = await fetchAccountHistoryPage(ACCOUNT);
    expect(res).toEqual({ entries: [], nextCursor: null, accountNotFound: true });
  });

  it("surfaces a readable error when Horizon fails on a later page", async () => {
    mockOpsCall.mockRejectedValue({ response: { status: 400 } });
    await expect(fetchAccountHistoryPage(ACCOUNT, "199")).rejects.toThrow(
      /Could not reach the Stellar network/
    );
  });
});
