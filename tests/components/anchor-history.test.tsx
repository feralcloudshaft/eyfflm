// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HistoryList } from "../../components/HistoryList";
import {
  savePendingRecord,
  type AnchorConfig,
  type AnchorStorage,
  type PendingAnchorRecord,
} from "../../lib/anchors/sep24";
import {
  describeAnchorStatus,
  type AnchorTransactionSnapshot,
} from "../../lib/anchors/status";
import { createHarness, flush, type Harness } from "./helpers";
import {
  MOCK_ANCHOR_ORIGIN,
  MOCK_ASSET_ISSUER,
  MOCK_CLIENT_ACCOUNT,
  MOCK_SIGNING_KEY,
} from "../fixtures/anchors";

/**
 * Anchor rows in history (issue #58): anchor-reported rows are
 * distinct from Horizon rows, and an explorer link appears only for a
 * Horizon-confirmed hash. Polling cadence itself is covered with fake
 * timers in tests/anchors-status.test.ts.
 */

let wallet: Record<string, unknown>;
const fetchAccountHistoryPage = vi.fn();

vi.mock("../../components/WalletProvider", () => ({
  useWallet: () => wallet,
}));

vi.mock("../../lib/stellar/history", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/stellar/history")>();
  return {
    ...actual,
    fetchAccountHistoryPage: (...args: unknown[]) => fetchAccountHistoryPage(...args),
  };
});

const config: AnchorConfig = {
  id: "example-anchor",
  name: "Example Anchor",
  homeDomain: "anchor.example.test",
  webAuthEndpoint: `${MOCK_ANCHOR_ORIGIN}/auth`,
  signingKey: MOCK_SIGNING_KEY,
  transferServerSep24: `${MOCK_ANCHOR_ORIGIN}/sep24`,
  assets: [{ code: "USDTEST", issuer: MOCK_ASSET_ISSUER }],
};

const HASH = "b".repeat(64);

function memoryStorage(): AnchorStorage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

function pendingRecord(
  overrides: Partial<PendingAnchorRecord> = {}
): PendingAnchorRecord {
  return {
    id: "tx-anchor-1",
    anchorId: config.id,
    anchorName: config.name,
    assetCode: "USDTEST",
    assetIssuer: MOCK_ASSET_ISSUER,
    direction: "deposit",
    account: MOCK_CLIENT_ACCOUNT,
    amount: "100",
    memo: null,
    createdAt: new Date().toISOString(),
    state: "pending",
    status: "pending_anchor",
    interactiveUrl: `${MOCK_ANCHOR_ORIGIN}/sep24/interactive?tx=tx-anchor-1`,
    ...overrides,
  };
}

function snapshot(
  status: string,
  extra: Partial<AnchorTransactionSnapshot> = {}
): AnchorTransactionSnapshot {
  return {
    anchorId: config.id,
    transactionId: "tx-anchor-1",
    protocol: "sep24",
    direction: "deposit",
    status: describeAnchorStatus(status),
    amountIn: "100",
    amountOut: "98",
    ...extra,
  };
}

function onChainPage() {
  return {
    entries: [
      {
        id: "op-1",
        operationType: "payment",
        direction: "received",
        amount: "5",
        assetCode: "native",
        counterparty: MOCK_ASSET_ISSUER,
        createdAt: new Date().toISOString(),
        successful: true,
        hash: "c".repeat(64),
      },
    ],
    nextCursor: null,
  };
}

let h: Harness;
beforeEach(() => {
  wallet = {
    publicKey: MOCK_CLIENT_ACCOUNT,
    walletStatus: "unlocked",
    balances: [],
    reserve: null,
    notFunded: false,
    status: "ready",
    error: null,
    liveEvents: [],
    refresh: vi.fn(async () => {}),
    friendlyError: (e: unknown) => (e instanceof Error ? e.message : "error"),
  };
  fetchAccountHistoryPage.mockReset();
  fetchAccountHistoryPage.mockResolvedValue(onChainPage());
  h = createHarness();
});
afterEach(async () => {
  await h.unmount();
  vi.useRealTimers();
});

function anchorRow(): HTMLElement {
  const row = h.container.querySelector('[data-status-source="anchor"]');
  if (!row) throw new Error(`anchor row not found in: ${h.text()}`);
  return row as HTMLElement;
}

function explorerLinks(scope: ParentNode): HTMLAnchorElement[] {
  return Array.from(scope.querySelectorAll("a")).filter((a) =>
    a.textContent?.includes("Explorer")
  );
}

async function renderWithAnchor(opts: {
  record?: PendingAnchorRecord;
  fetchStatus: () => Promise<AnchorTransactionSnapshot>;
  confirmHash?: (hash: string) => Promise<boolean>;
}) {
  const storage = memoryStorage();
  savePendingRecord(opts.record ?? pendingRecord(), [config], storage);
  await h.render(
    <HistoryList
      anchorHistory={{
        anchors: [config],
        storage,
        pollerDeps: {
          fetchStatus: async () => opts.fetchStatus(),
          random: () => 0,
        },
        confirmHash: opts.confirmHash ?? (async () => false),
      }}
    />
  );
  await flush();
  await flush();
}

describe("HistoryList anchor rows", () => {
  it("anchor row is distinct from the Horizon row and has no explorer link while pending", async () => {
    await renderWithAnchor({
      fetchStatus: async () => snapshot("pending_anchor"),
    });
    const row = anchorRow();
    expect(row.textContent).toContain("Anchor deposit · 98 USDTEST");
    expect(row.textContent).toContain("Anchor");
    expect(row.textContent).toContain("Waiting for the anchor");
    expect(row.textContent).toContain("anchor-reported");
    expect(row.textContent).toContain("not confirmed on-chain");
    expect(explorerLinks(row)).toHaveLength(0);
    // The Horizon row keeps its own explorer link and Received badge.
    expect(h.text()).toContain("+5 XLM");
    expect(h.text()).toContain("Received");
    expect(explorerLinks(h.container)).toHaveLength(1);
    // Anchor rows are excluded from the monthly summary totals.
    expect(h.text()).toContain("not included in the monthly summary");
  });

  it("completed with missing stellar_transaction_id: honest copy, no link, not on-chain complete", async () => {
    await renderWithAnchor({
      fetchStatus: async () => snapshot("completed"),
      confirmHash: async () => true, // even if Horizon would confirm *something*
    });
    const row = anchorRow();
    expect(row.textContent).toContain("Anchor reports completed");
    expect(row.textContent).toContain("no on-chain transaction id");
    expect(row.textContent).toContain("cannot confirm settlement");
    expect(row.textContent).not.toContain("On-chain confirmed");
    expect(explorerLinks(row)).toHaveLength(0);
  });

  it("claimed hash unconfirmed by Horizon: no explorer link", async () => {
    await renderWithAnchor({
      fetchStatus: async () => snapshot("completed", { stellarTransactionId: HASH }),
      confirmHash: async () => false,
    });
    await flush();
    const row = anchorRow();
    expect(row.textContent).toContain("not confirmed on Horizon yet");
    expect(explorerLinks(row)).toHaveLength(0);
    expect(row.textContent).not.toContain("On-chain confirmed");
  });

  it("Horizon-confirmed hash: explorer link and on-chain confirmed badge", async () => {
    await renderWithAnchor({
      fetchStatus: async () => snapshot("completed", { stellarTransactionId: HASH }),
      confirmHash: async (hash) => hash === HASH,
    });
    await flush();
    await flush();
    const row = anchorRow();
    expect(row.textContent).toContain("On-chain confirmed");
    const links = explorerLinks(row);
    expect(links).toHaveLength(1);
    expect(links[0].href).toContain(HASH);
  });

  it("unknown anchor status renders generically without crashing", async () => {
    await renderWithAnchor({
      fetchStatus: async () => snapshot("pending_moon_phase"),
    });
    const row = anchorRow();
    expect(row.textContent).toContain("pending_moon_phase");
    expect(row.textContent).toContain("does not recognise");
  });

  it("polled status updates the row after the 10s interval, not before", async () => {
    vi.useFakeTimers();
    const statuses = ["pending_anchor", "pending_external"];
    const storage = memoryStorage();
    savePendingRecord(pendingRecord(), [config], storage);
    await h.render(
      <HistoryList
        anchorHistory={{
          anchors: [config],
          storage,
          pollerDeps: {
            fetchStatus: async () => snapshot(statuses.shift() ?? "pending_external"),
            random: () => 0,
          },
          confirmHash: async () => false,
        }}
      />
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(anchorRow().textContent).toContain("Waiting for the anchor");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_999);
    });
    expect(anchorRow().textContent).toContain("Waiting for the anchor");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(anchorRow().textContent).toContain("Waiting on an external system");
  });

  it("does not poll while the wallet is locked", async () => {
    wallet = { ...wallet, walletStatus: "locked" };
    const fetchStatus = vi.fn(async () => snapshot("pending_anchor"));
    await renderWithAnchor({ fetchStatus });
    expect(fetchStatus).not.toHaveBeenCalled();
    // The last known (record) status still renders honestly.
    expect(anchorRow().textContent).toContain("anchor-reported");
  });
});
