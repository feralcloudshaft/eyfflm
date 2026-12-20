// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StrKey } from "@stellar/stellar-sdk";

import { LiquidityPoolPositions } from "../../components/LiquidityPoolPositions";
import {
  buildPoolPosition,
  type LiquidityPoolPositionsResult,
} from "../../lib/stellar/liquidity-pools";
import { createHarness, type Harness } from "./helpers";

const ISSUER = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(3));
const POOL_A = "a".repeat(64);

let h: Harness;
beforeEach(() => {
  h = createHarness();
});
afterEach(async () => {
  await h.unmount();
});

function resultWith(
  positions: LiquidityPoolPositionsResult["positions"]
): LiquidityPoolPositionsResult {
  return {
    positions,
    accountFetchedAt: Date.UTC(2026, 11, 21, 18, 0, 0),
    poolsFetchedAt: Date.UTC(2026, 11, 21, 18, 0, 5),
    snapshotSkew: false,
  };
}

describe("LiquidityPoolPositions", () => {
  it("renders pair, fee, shares, underlying, explainer, and combined exposure", async () => {
    const position = buildPoolPosition(
      { poolId: POOL_A, shares: "10", sharesStroops: 100_000_000n },
      {
        id: POOL_A,
        fee_bp: 30,
        total_shares: "100.0000000",
        reserves: [
          { asset: "native", amount: "1000.0000000" },
          { asset: `USDC:${ISSUER}`, amount: "500.0000000" },
        ],
      }
    );
    await h.render(
      <LiquidityPoolPositions
        result={resultWith([position])}
        directBalances={[
          { assetCode: "native", total: "100" },
          { assetCode: "USDC", assetIssuer: ISSUER, total: "50" },
        ]}
      />
    );
    const text = h.text();
    expect(text).toContain("Liquidity pool positions");
    expect(text).toContain("XLM / USDC pool shares");
    expect(text).toContain("0.30% fee");
    expect(text).toContain("10 shares (10% of the pool)");
    expect(text).toContain("≈ 100 XLM");
    expect(text).toContain("≈ 50 USDC");
    expect(text).toContain("not ordinary");
    expect(text).toContain("Combined exposure");
    expect(text).toContain("100 direct + 100 via pools = 200 XLM");
    expect(text).toContain("Pool details as of");
  });

  it("renders unavailable pool data with shares and unknown underlying", async () => {
    const position = buildPoolPosition(
      { poolId: POOL_A, shares: "3", sharesStroops: 30_000_000n },
      null,
      { unavailableReason: "Pool details could not be loaded from Horizon." }
    );
    await h.render(
      <LiquidityPoolPositions result={resultWith([position])} directBalances={[]} />
    );
    expect(h.text()).toContain("3 shares");
    expect(h.text()).toContain("Underlying reserves unknown");
  });

  it("renders nothing without pool positions (ordinary balances unaffected)", async () => {
    await h.render(
      <LiquidityPoolPositions result={resultWith([])} directBalances={[]} />
    );
    expect(h.text()).toBe("");
  });
});
