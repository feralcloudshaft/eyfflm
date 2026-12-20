// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
import { describe, expect, it, vi } from "vitest";

import {
  buildAnchorHistoryEntries,
  confirmAnchorTransactionOnHorizon,
  isAnchorHistoryEntry,
  mergeHistoryRows,
  toAnchorHistoryEntry,
} from "../lib/anchors/history";
import { describeAnchorStatus, type TrackedAnchorStatus } from "../lib/anchors/status";
import type { PendingAnchorRecord } from "../lib/anchors/sep24";
import type { HistoryOperationEntry } from "../lib/stellar/history";
import { MOCK_ASSET_ISSUER, MOCK_CLIENT_ACCOUNT } from "./fixtures/anchors";

/**
 * Anchor history adapter (issue #58): statusSource "anchor" rows, and
 * the rule that an explorer link / on-chain-complete requires a
 * Horizon-confirmed hash — anchor status alone never suffices.
 */

const HASH = "a".repeat(64);

function record(overrides: Partial<PendingAnchorRecord> = {}): PendingAnchorRecord {
  return {
    id: "tx-1",
    anchorId: "example-anchor",
    anchorName: "Example Anchor",
    assetCode: "USDTEST",
    assetIssuer: MOCK_ASSET_ISSUER,
    direction: "deposit",
    account: MOCK_CLIENT_ACCOUNT,
    amount: "100",
    memo: null,
    createdAt: "2026-12-21T00:00:00.000Z",
    state: "pending",
    status: "pending_anchor",
    ...overrides,
  };
}

function tracked(
  status: string,
  snapshotExtra: Partial<NonNullable<TrackedAnchorStatus["snapshot"]>> = {},
  overrides: Partial<TrackedAnchorStatus> = {}
): TrackedAnchorStatus {
  const info = describeAnchorStatus(status);
  return {
    key: "example-anchor:tx-1",
    anchorId: "example-anchor",
    anchorName: "Example Anchor",
    transactionId: "tx-1",
    protocol: "sep24",
    account: MOCK_CLIENT_ACCOUNT,
    direction: "deposit",
    assetCode: "USDTEST",
    assetIssuer: MOCK_ASSET_ISSUER,
    snapshot: {
      anchorId: "example-anchor",
      transactionId: "tx-1",
      protocol: "sep24",
      direction: "deposit",
      status: info,
      ...snapshotExtra,
    },
    status: info,
    terminal: info.terminal,
    polling: !info.terminal,
    inFlight: false,
    consecutiveFailures: 0,
    createdAt: "2026-12-21T00:00:00.000Z",
    updatedAt: "2026-12-21T00:01:00.000Z",
    statusRegressed: false,
    ...overrides,
  };
}

describe("toAnchorHistoryEntry", () => {
  it("labels rows statusSource anchor with anchor-reported copy", () => {
    const entry = toAnchorHistoryEntry({
      record: record(),
      tracked: tracked("pending_anchor", { amountIn: "100", amountOut: "98" }),
    })!;
    expect(entry.statusSource).toBe("anchor");
    expect(isAnchorHistoryEntry(entry)).toBe(true);
    expect(entry.headline).toBe("Anchor deposit · 98 USDTEST");
    expect(entry.subline).toContain("Example Anchor");
    expect(entry.subline).toContain("anchor-reported");
    expect(entry.explorerHash).toBeNull();
    expect(entry.completeOnChain).toBe(false);
    expect(entry.confirmationNote).toMatch(/not confirmed on-chain/);
  });

  it("completed without stellar_transaction_id: no link, no on-chain complete", () => {
    const entry = toAnchorHistoryEntry({
      record: record({ state: "returned", status: "completed" }),
      tracked: tracked("completed", { amountOut: "98" }),
      horizonConfirmed: true, // even a stray true cannot invent a hash
    })!;
    expect(entry.status.terminal).toBe(true);
    expect(entry.stellarTransactionId).toBeUndefined();
    expect(entry.explorerHash).toBeNull();
    expect(entry.completeOnChain).toBe(false);
    expect(entry.confirmationNote).toMatch(/no on-chain transaction id/);
    expect(entry.confirmationNote).toMatch(/cannot confirm settlement/);
  });

  it("claimed hash without Horizon confirmation gets no explorer link", () => {
    const entry = toAnchorHistoryEntry({
      tracked: tracked("completed", { stellarTransactionId: HASH }),
      horizonConfirmed: false,
    })!;
    expect(entry.stellarTransactionId).toBe(HASH);
    expect(entry.explorerHash).toBeNull();
    expect(entry.completeOnChain).toBe(false);
    expect(entry.confirmationNote).toMatch(/not confirmed on Horizon yet/);
  });

  it("Horizon-confirmed hash yields explorer link and on-chain complete", () => {
    const entry = toAnchorHistoryEntry({
      tracked: tracked("completed", { stellarTransactionId: HASH }),
      horizonConfirmed: true,
    })!;
    expect(entry.explorerHash).toBe(HASH);
    expect(entry.completeOnChain).toBe(true);
    expect(entry.confirmationNote).toMatch(/Confirmed on-chain/);
  });

  it("withdrawals show amount in; missing amounts are never invented", () => {
    const withdraw = toAnchorHistoryEntry({
      record: record({ direction: "withdraw", amount: null }),
      tracked: tracked(
        "pending_external",
        { amountIn: "50", amountOut: "49" },
        { direction: "withdraw" }
      ),
    })!;
    expect(withdraw.headline).toBe("Anchor withdraw · 50 USDTEST");

    const noAmount = toAnchorHistoryEntry({
      record: record({ amount: null, status: "incomplete" }),
    })!;
    expect(noAmount.amount).toBeUndefined();
    expect(noAmount.headline).toBe("Anchor deposit · USDTEST");
    expect(noAmount.headline).not.toContain("0");
  });

  it("unknown status renders generically; empty input returns null", () => {
    const entry = toAnchorHistoryEntry({
      tracked: tracked("pending_moon_phase"),
    })!;
    expect(entry.status.status).toBeNull();
    expect(entry.subline).toContain("pending_moon_phase");
    expect(toAnchorHistoryEntry({})).toBeNull();
  });
});

describe("buildAnchorHistoryEntries + mergeHistoryRows", () => {
  it("dedupes record+tracked pairs and applies confirmed hashes", () => {
    const entries = buildAnchorHistoryEntries({
      records: [record()],
      tracked: [tracked("completed", { stellarTransactionId: HASH })],
      confirmedHashes: new Set([HASH]),
    });
    expect(entries).toHaveLength(1);
    expect(entries[0].explorerHash).toBe(HASH);
  });

  it("merges newest-first, Horizon first on ties, sources labelled", () => {
    const onChain: HistoryOperationEntry[] = [
      {
        id: "op-1",
        hash: HASH,
        direction: "received",
        assetCode: "USDTEST",
        amount: "98",
        counterparty: MOCK_ASSET_ISSUER,
        createdAt: "2026-12-21T00:00:00.000Z",
        successful: true,
        operationType: "payment",
      },
    ];
    const anchor = buildAnchorHistoryEntries({
      tracked: [
        tracked("completed", { stellarTransactionId: HASH }),
        tracked(
          "pending_anchor",
          {},
          {
            key: "example-anchor:tx-2",
            transactionId: "tx-2",
            createdAt: "2026-12-22T00:00:00.000Z",
            snapshot: {
              anchorId: "example-anchor",
              transactionId: "tx-2",
              protocol: "sep24",
              status: describeAnchorStatus("pending_anchor"),
              startedAt: "2026-12-22T00:00:00.000Z",
            },
          }
        ),
      ],
      confirmedHashes: new Set([HASH]),
    });
    const rows = mergeHistoryRows(onChain, anchor);
    expect(rows.map((r) => `${r.kind}:${r.id}`)).toEqual([
      "anchor:anchor:example-anchor:tx-2",
      "on-chain:op-1",
      "anchor:anchor:example-anchor:tx-1",
    ]);
    expect(rows.map((r) => r.statusSource)).toEqual(["anchor", "horizon", "anchor"]);
  });
});

describe("confirmAnchorTransactionOnHorizon", () => {
  it("true only when Horizon reports success", async () => {
    await expect(
      confirmAnchorTransactionOnHorizon(HASH, {
        lookup: async () => ({ successful: true }),
      })
    ).resolves.toBe(true);
    await expect(
      confirmAnchorTransactionOnHorizon(HASH, {
        lookup: async () => ({ successful: false }),
      })
    ).resolves.toBe(false);
    await expect(
      confirmAnchorTransactionOnHorizon(HASH, { lookup: async () => null })
    ).resolves.toBe(false);
  });

  it("malformed hash never reaches Horizon; transient errors throw", async () => {
    const lookup = vi.fn(async () => ({ successful: true }));
    await expect(
      confirmAnchorTransactionOnHorizon("not-a-hash", { lookup })
    ).resolves.toBe(false);
    expect(lookup).not.toHaveBeenCalled();
    await expect(
      confirmAnchorTransactionOnHorizon(HASH, {
        lookup: async () => {
          throw new Error("horizon 503");
        },
      })
    ).rejects.toThrow("horizon 503");
  });
});
