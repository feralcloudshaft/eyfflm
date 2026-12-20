// free signals: https://194-242-56-10.sslip.io/m/gh
import { describe, expect, it } from "vitest";

import {
  DUPLICATE_PAYMENT_WINDOW_MS,
  findLikelyDuplicate,
} from "../lib/stellar/duplicate-check";
import type { HistoryEntry } from "../lib/stellar/payments";

const now = Date.parse("2026-01-01T00:10:00.000Z");
const destination = "GCDNJUBQSX7AJWLJACMJ7I4BC3Z47BQUTMHEICZLE6MU4KQBRYG5JY6B";
const issuer = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

function entry(overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    id: "1",
    hash: "prior-hash",
    direction: "sent",
    assetCode: "USD",
    assetIssuer: issuer,
    amount: "12.5",
    counterparty: destination,
    createdAt: new Date(now - 60_000).toISOString(),
    memo: "invoice",
    successful: true,
    ...overrides,
  };
}

const pending = {
  destination,
  assetCode: "USD",
  assetIssuer: issuer,
  amount: "12.5000000",
  memo: "invoice",
};

describe("findLikelyDuplicate", () => {
  it("matches the destination, exact stroops, issuer, memo, and recent successful sends", () => {
    expect(findLikelyDuplicate(pending, [entry()], now)?.hash).toBe("prior-hash");
  });

  it("does not match different issuers, memo, or amount stroops", () => {
    expect(
      findLikelyDuplicate(pending, [entry({ assetIssuer: destination })], now)
    ).toBeNull();
    expect(findLikelyDuplicate(pending, [entry({ memo: "other" })], now)).toBeNull();
    expect(findLikelyDuplicate(pending, [entry({ amount: "12.5000001" })], now)).toBeNull();
  });

  it("ignores failed, received, old, and implausibly future-dated history", () => {
    const tooOld = new Date(now - DUPLICATE_PAYMENT_WINDOW_MS - 1).toISOString();
    const tooFarAhead = new Date(now + 60_001).toISOString();
    expect(findLikelyDuplicate(pending, [entry({ successful: false })], now)).toBeNull();
    expect(findLikelyDuplicate(pending, [entry({ direction: "received" })], now)).toBeNull();
    expect(findLikelyDuplicate(pending, [entry({ createdAt: tooOld })], now)).toBeNull();
    expect(
      findLikelyDuplicate(pending, [entry({ createdAt: tooFarAhead })], now)
    ).toBeNull();
  });
});
