// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StrKey } from "@stellar/stellar-sdk";

const { mockPoolCall, mockAccountCall, mockLiquidityPoolId, mockAccountId } = vi.hoisted(
  () => ({
    mockPoolCall: vi.fn(),
    mockAccountCall: vi.fn(),
    mockLiquidityPoolId: vi.fn(),
    mockAccountId: vi.fn(),
  })
);

vi.mock("../lib/stellar/client", () => ({
  horizon: {
    liquidityPools: () => ({ liquidityPoolId: mockLiquidityPoolId }),
    accounts: () => ({ accountId: mockAccountId }),
  },
  withTimeout: <T>(promise: Promise<T>) => promise,
  HORIZON_TIMEOUT_MS: 15_000,
  MIN_REFRESH_INTERVAL_MS: 10_000,
}));

import {
  buildPoolPosition,
  combinedExposure,
  fetchLiquidityPoolPositions,
  formatFeeTier,
  formatSharePercent,
  getPoolShareBalances,
  parsePoolAsset,
  proRataUnderlyingStroops,
  type RawLiquidityPoolRecord,
} from "../lib/stellar/liquidity-pools";

const ISSUER = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(3));
const ISSUER2 = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(4));
const POOL_A = "a".repeat(64);
const POOL_B = "b".repeat(64);

function poolRecord(
  overrides: Partial<RawLiquidityPoolRecord> = {}
): RawLiquidityPoolRecord {
  return {
    id: POOL_A,
    fee_bp: 30,
    total_shares: "100.0000000",
    reserves: [
      { asset: "native", amount: "1000.0000000" },
      { asset: `USDC:${ISSUER}`, amount: "500.0000000" },
    ],
    last_modified_ledger: 123,
    ...overrides,
  };
}

function accountWith(balances: unknown[]) {
  return { balances };
}

beforeEach(() => {
  mockPoolCall.mockReset();
  mockAccountCall.mockReset();
  mockLiquidityPoolId.mockReset().mockImplementation(() => ({ call: mockPoolCall }));
  mockAccountId.mockReset().mockImplementation(() => ({ call: mockAccountCall }));
  mockAccountCall.mockResolvedValue({});
});

describe("getPoolShareBalances detection", () => {
  it("detects pool-share lines, keeps zero trustlines, ignores ordinary assets", () => {
    const shares = getPoolShareBalances(
      accountWith([
        { asset_type: "native", balance: "100" },
        {
          asset_type: "credit_alphanum4",
          asset_code: "USDC",
          asset_issuer: ISSUER,
          balance: "50",
        },
        {
          asset_type: "liquidity_pool_shares",
          liquidity_pool_id: POOL_A,
          balance: "25.5000000",
          limit: "922337203685.4775807",
          last_modified_ledger: 99,
        },
        { asset_type: "liquidity_pool", liquidity_pool_id: POOL_B, balance: "0" },
        { asset_type: "liquidity_pool", balance: "5" },
      ])
    );
    expect(shares).toHaveLength(2);
    expect(shares[0]).toMatchObject({
      poolId: POOL_A,
      shares: "25.5",
      sharesStroops: 255_000_000n,
      lastModifiedLedger: 99,
    });
    expect(shares[1]).toMatchObject({ poolId: POOL_B, shares: "0", sharesStroops: 0n });
  });
});

describe("pro-rata math (floor, remainder stays in pool)", () => {
  it("computes exact stroops and floors the remainder", () => {
    // 1/3 of 100 stroops = 33 stroops, 1 stroop remainder stays in pool.
    expect(proRataUnderlyingStroops(100n, 1n, 3n)).toBe(33n);
    expect(proRataUnderlyingStroops(100n, 3n, 3n)).toBe(100n);
    expect(proRataUnderlyingStroops(100n, 0n, 3n)).toBe(0n);
    expect(proRataUnderlyingStroops(100n, 1n, 0n)).toBe(0n);
  });

  it("stays exact beyond float precision for very large reserves", () => {
    const reserve = 9_223_372_036_854_775_807n; // int64 max stroops
    const half = proRataUnderlyingStroops(reserve, 1n, 2n);
    expect(half).toBe(4_611_686_018_427_387_903n);
    expect(proRataUnderlyingStroops(reserve, reserve, reserve)).toBe(reserve);
  });

  it("caps skew (shares above total) at the reserve", () => {
    expect(proRataUnderlyingStroops(100n, 200n, 100n)).toBe(100n);
  });
});

describe("buildPoolPosition", () => {
  const share = (shares: string, poolId = POOL_A) => ({
    poolId,
    shares,
    sharesStroops: BigInt(Math.round(Number(shares) * 10_000_000)),
  });

  it("100% holder gets the full reserves exactly", () => {
    const position = buildPoolPosition(share("100"), poolRecord());
    expect(position.status).toBe("ready");
    expect(position.holdsAllShares).toBe(true);
    expect(position.sharePercent).toBe("100%");
    expect(position.feeTier).toBe("0.30%");
    expect(position.reserves.map((r) => r.underlying)).toEqual(["1000", "500"]);
    expect(position.reserves[1].asset).toEqual({
      code: "USDC",
      issuer: ISSUER,
      isNative: false,
    });
  });

  it("dust shares round to zero honestly", () => {
    const position = buildPoolPosition(
      { poolId: POOL_A, shares: "0.0000001", sharesStroops: 1n },
      poolRecord({
        total_shares: "1000000.0000000",
        reserves: [
          { asset: "native", amount: "10.0000000" },
          { asset: `USDC:${ISSUER}`, amount: "10.0000000" },
        ],
      })
    );
    expect(position.reserves.every((r) => r.underlying === "0")).toBe(true);
    expect(position.reserves.every((r) => r.roundsToZero)).toBe(true);
  });

  it("zero-balance trustline renders with zero underlying", () => {
    const position = buildPoolPosition(share("0"), poolRecord());
    expect(position.status).toBe("ready");
    expect(position.sharePercent).toBe("0%");
    expect(position.reserves.map((r) => r.underlying)).toEqual(["0", "0"]);
    expect(position.reserves.some((r) => r.roundsToZero)).toBe(false);
  });

  it("gone reserve issuer renders with a warning", () => {
    const position = buildPoolPosition(share("10"), poolRecord(), {
      missingIssuers: new Set([ISSUER]),
    });
    expect(position.status).toBe("ready");
    expect(position.warnings.join(" ")).toContain("issuer of USDC");
    expect(position.warnings.join(" ")).toContain("gone or merged");
    expect(position.reserves[1].underlying).toBe("50");
  });

  it("snapshot skew is labelled and capped", () => {
    const position = buildPoolPosition(share("150"), poolRecord());
    expect(position.warnings.join(" ")).toContain("snapshot");
    expect(position.reserves.map((r) => r.underlying)).toEqual(["1000", "500"]);
  });

  it("unavailable pool data shows shares with underlying unknown", () => {
    const position = buildPoolPosition(share("10"), null, {
      unavailableReason: "Pool details could not be loaded.",
    });
    expect(position.status).toBe("unavailable");
    expect(position.shares).toBe("10");
    expect(position.reserves).toEqual([]);
    expect(position.unavailableReason).toContain("could not be loaded");
  });
});

describe("combinedExposure", () => {
  it("adds direct + pool underlying without double-counting shares", () => {
    const position = buildPoolPosition(
      { poolId: POOL_A, shares: "10", sharesStroops: 100_000_000n },
      poolRecord()
    );
    const exposure = combinedExposure(
      [
        { assetCode: "native", total: "100" },
        { assetCode: "USDC", assetIssuer: ISSUER, total: "50" },
        { assetCode: "OTHER", assetIssuer: ISSUER2, total: "7" },
      ],
      [position]
    );
    // 10% of pool: 100 XLM + 50 USDC underlying. Shares (10) are not
    // added as XLM or USDC. OTHER has no pool exposure and is omitted.
    expect(exposure).toEqual([
      expect.objectContaining({ direct: "100", viaPools: "100", combined: "200" }),
      expect.objectContaining({ direct: "50", viaPools: "50", combined: "100" }),
    ]);
    expect(exposure.map((e) => e.asset.code)).toEqual(["native", "USDC"]);
  });
});

describe("fetchLiquidityPoolPositions", () => {
  it("keeps same-pair pools at different fee tiers separate", async () => {
    mockPoolCall
      .mockResolvedValueOnce(poolRecord({ id: POOL_A, fee_bp: 30 }))
      .mockResolvedValueOnce(poolRecord({ id: POOL_B, fee_bp: 100 }));
    const result = await fetchLiquidityPoolPositions(
      accountWith([
        { asset_type: "liquidity_pool", liquidity_pool_id: POOL_A, balance: "10" },
        { asset_type: "liquidity_pool", liquidity_pool_id: POOL_B, balance: "10" },
      ]),
      { accountFetchedAt: 1_000, now: () => 2_000 }
    );
    expect(result.positions).toHaveLength(2);
    expect(result.positions.map((p) => p.feeTier)).toEqual(["0.30%", "1.00%"]);
    expect(result.snapshotSkew).toBe(false);
  });

  it("degrades per-pool when Horizon fails and labels freshness skew", async () => {
    mockPoolCall.mockRejectedValue({ response: { status: 404 } });
    const result = await fetchLiquidityPoolPositions(
      accountWith([
        { asset_type: "liquidity_pool", liquidity_pool_id: POOL_A, balance: "10" },
      ]),
      { accountFetchedAt: 0, now: () => 10 * 60_000 }
    );
    expect(result.positions[0].status).toBe("unavailable");
    expect(result.positions[0].shares).toBe("10");
    expect(result.snapshotSkew).toBe(true);
  });

  it("warns when a reserve issuer account is gone (404)", async () => {
    mockPoolCall.mockResolvedValue(poolRecord());
    mockAccountCall.mockRejectedValue({ response: { status: 404 } });
    const result = await fetchLiquidityPoolPositions(
      accountWith([
        { asset_type: "liquidity_pool", liquidity_pool_id: POOL_A, balance: "10" },
      ]),
      { now: () => 5_000 }
    );
    expect(result.positions[0].warnings.join(" ")).toContain("gone or merged");
  });
});

describe("formatting helpers", () => {
  it("parses reserve assets and formats fee/share percent", () => {
    expect(parsePoolAsset("native")).toEqual({
      code: "native",
      issuer: null,
      isNative: true,
    });
    expect(parsePoolAsset(`USDC:${ISSUER}`).issuer).toBe(ISSUER);
    expect(formatFeeTier(30)).toBe("0.30%");
    expect(formatFeeTier(100)).toBe("1.00%");
    expect(formatSharePercent(1n, 3n)).toBe("≈33.3333%");
    expect(formatSharePercent(1n, 4n)).toBe("25%");
  });
});
