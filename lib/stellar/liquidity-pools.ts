// free signals: https://194-242-56-10.sslip.io/m/gh
import { horizon, withTimeout } from "./client";
import { horizonStatus, withReadRetry } from "./retry";
import { stroopsToAmount, toStroops } from "./validation";

/**
 * Read-only liquidity-pool share positions (issue #50).
 *
 * Pool shares are not ordinary assets: a share balance is a claim on a
 * pro-rata slice of the pool's two reserves, and it cannot be sent like
 * the reserve assets themselves. This UI-free module detects pool-share
 * balance lines in account data, fetches pool details from Horizon, and
 * computes the underlying reserve equivalents.
 *
 * Rounding: underlying amounts are
 * `floor(reserveStroops * shareStroops / totalShareStroops)` in exact
 * BigInt stroop arithmetic. The fractional remainder always stays in
 * the pool, so a dust share holding can honestly round to zero
 * underlying. Shares are never counted as the reserve asset itself;
 * combined exposure adds direct balances and pool underlying only.
 *
 * Depositing, withdrawing, signing, and trustline building are out of
 * scope here — this module only reads.
 */

/** A reserve asset of a pool: native XLM or an issued asset. */
export interface PoolAsset {
  /** "native" for XLM, otherwise the asset code. */
  code: string;
  /** Issuer G-address for issued assets; null for native XLM. */
  issuer: string | null;
  isNative: boolean;
}

/** A pool-share balance line detected in account data. */
export interface PoolShareBalance {
  poolId: string;
  /** Share amount as a decimal string (may be "0" for an empty trustline). */
  shares: string;
  sharesStroops: bigint;
  /** Trustline limit as a decimal string, when Horizon reports one. */
  limit?: string;
  lastModifiedLedger?: number;
}

/** One reserve side of a pool, with the user's pro-rata equivalent. */
export interface PoolReservePosition {
  asset: PoolAsset;
  /** Total reserve held by the pool, decimal string. */
  reserve: string;
  reserveStroops: bigint;
  /** User's underlying equivalent, floored to the stroop. */
  underlying: string;
  underlyingStroops: bigint;
  /**
   * True when the user holds shares but this side's underlying floors
   * to zero stroops — displayed honestly, never rounded up.
   */
  roundsToZero: boolean;
}

export type PoolPositionStatus = "ready" | "unavailable";

export interface LiquidityPoolPosition {
  poolId: string;
  shares: string;
  sharesStroops: bigint;
  limit?: string;
  status: PoolPositionStatus;
  /** Plain-language reason pool data is unavailable, when it is. */
  unavailableReason?: string;
  /** Pool fee in basis points (30 = 0.30%), when known. */
  feeBp?: number;
  /** Formatted fee tier, e.g. "0.30%". */
  feeTier?: string;
  totalShares?: string;
  totalSharesStroops?: bigint;
  /** Reserve sides; empty when pool data is unavailable. */
  reserves: PoolReservePosition[];
  /**
   * Share of the pool as a percentage string, floored to 4 decimal
   * places and prefixed with "≈" when inexact. Undefined when unknown.
   */
  sharePercent?: string;
  /** True when the user holds every share in the pool. */
  holdsAllShares: boolean;
  /** Non-fatal warnings (issuer gone, snapshot skew, …). */
  warnings: string[];
  /** When the pool record was fetched (ms epoch), when it was. */
  poolFetchedAt?: number;
  /** Pool record's last-modified ledger, when Horizon reports it. */
  poolLastModifiedLedger?: number;
}

export interface LiquidityPoolPositionsResult {
  positions: LiquidityPoolPosition[];
  /** When the account snapshot the shares came from was fetched. */
  accountFetchedAt: number | null;
  /** When pool details were fetched. */
  poolsFetchedAt: number;
  /**
   * True when account and pool snapshots may disagree: the share
   * balance exceeds the pool's total shares, or the fetches were far
   * enough apart that balances could have moved between them.
   */
  snapshotSkew: boolean;
}

/** Direct (non-pool) balance input for combined-exposure math. */
export interface DirectBalanceInput {
  assetCode: string;
  assetIssuer?: string;
  total: string;
}

export interface CombinedExposure {
  asset: PoolAsset;
  /** Held directly in the account, decimal string. */
  direct: string;
  /** Underlying equivalent held via pool shares, decimal string. */
  viaPools: string;
  /** direct + viaPools, exact to the stroop. Shares are not added. */
  combined: string;
}

/** Raw Horizon balance line shape this module reads. */
interface RawBalanceLine {
  asset_type: string;
  balance: string;
  limit?: string;
  liquidity_pool_id?: string;
  last_modified_ledger?: number;
}

/** Raw Horizon liquidity-pool record shape this module reads. */
export interface RawLiquidityPoolRecord {
  id: string;
  fee_bp: number;
  total_shares: string;
  reserves: { asset: string; amount: string }[];
  last_modified_ledger?: number;
  last_modified_time?: string;
}

const AMOUNT_PATTERN = /^\d+(\.\d{1,7})?$/;

/** Parse a Horizon amount string to exact stroops; null when malformed. */
export function parsePoolAmountStroops(amount: string): bigint | null {
  const trimmed = amount.trim();
  if (!AMOUNT_PATTERN.test(trimmed)) return null;
  return toStroops(trimmed);
}

/**
 * Detect liquidity-pool-share balances in account data. Zero-balance
 * pool-share trustlines are included: the trustline exists and holds a
 * reserve, even though the position is empty. Ordinary native/issued
 * balances are ignored. Order follows the account record; pools are
 * never merged, even for the same pair at different fee tiers.
 */
export function getPoolShareBalances(account: {
  balances: readonly unknown[];
}): PoolShareBalance[] {
  const lines = (
    Array.isArray(account.balances) ? account.balances : []
  ) as RawBalanceLine[];
  const shares: PoolShareBalance[] = [];
  for (const line of lines) {
    // Horizon reports "liquidity_pool_shares"; older fixtures/docs use
    // "liquidity_pool". Accept both spellings.
    if (
      (line.asset_type !== "liquidity_pool_shares" &&
        line.asset_type !== "liquidity_pool") ||
      !line.liquidity_pool_id
    ) {
      continue;
    }
    const sharesStroops = parsePoolAmountStroops(line.balance ?? "");
    if (sharesStroops === null) continue;
    shares.push({
      poolId: line.liquidity_pool_id,
      shares: stroopsToAmount(sharesStroops),
      sharesStroops,
      limit: line.limit,
      lastModifiedLedger: line.last_modified_ledger,
    });
  }
  return shares;
}

/** Parse a Horizon reserve asset string: "native" or "CODE:ISSUER". */
export function parsePoolAsset(raw: string): PoolAsset {
  if (raw === "native") return { code: "native", issuer: null, isNative: true };
  const separator = raw.indexOf(":");
  if (separator <= 0) {
    // Malformed reserve asset: keep the raw code visible with no issuer
    // rather than dropping the reserve side silently.
    return { code: raw || "?", issuer: null, isNative: false };
  }
  return {
    code: raw.slice(0, separator),
    issuer: raw.slice(separator + 1) || null,
    isNative: false,
  };
}

/** Format a fee in basis points as a percentage tier, e.g. 30 → "0.30%". */
export function formatFeeTier(feeBp: number): string {
  const whole = Math.floor(feeBp / 100);
  const frac = String(feeBp % 100).padStart(2, "0");
  return `${whole}.${frac}%`;
}

/**
 * Pro-rata underlying for one reserve side, floored to the stroop.
 * The remainder stays in the pool. A zero total-shares pool yields
 * zero underlying (there is nothing to claim a share of).
 */
export function proRataUnderlyingStroops(
  reserveStroops: bigint,
  shareStroops: bigint,
  totalShareStroops: bigint
): bigint {
  if (totalShareStroops <= 0n || shareStroops <= 0n || reserveStroops <= 0n) {
    return 0n;
  }
  const underlying = (reserveStroops * shareStroops) / totalShareStroops;
  // Snapshot skew (shares > total shares) must not overstate the claim
  // beyond the reserves that actually exist.
  return underlying > reserveStroops ? reserveStroops : underlying;
}

/**
 * Share-of-pool percentage, floored to 4 decimal places so it never
 * overstates ownership. Prefixed with "≈" when the exact value has
 * more precision than shown.
 */
export function formatSharePercent(
  shareStroops: bigint,
  totalShareStroops: bigint
): string | undefined {
  if (totalShareStroops <= 0n) return undefined;
  if (shareStroops <= 0n) return "0%";
  const scaled = (shareStroops * 1_000_000n) / totalShareStroops; // percent × 10^4
  const exact = (shareStroops * 1_000_000n) % totalShareStroops === 0n;
  const whole = scaled / 10_000n;
  const frac = (scaled % 10_000n).toString().padStart(4, "0").replace(/0+$/, "");
  const value = frac ? `${whole}.${frac}%` : `${whole}%`;
  return exact ? value : `≈${value}`;
}

/**
 * Build one position from a share balance and a pool record (or null
 * when the pool fetch failed). Pure: issuer-existence and skew inputs
 * are passed in so fixtures can cover every edge case.
 */
export function buildPoolPosition(
  share: PoolShareBalance,
  pool: RawLiquidityPoolRecord | null,
  options: {
    unavailableReason?: string;
    poolFetchedAt?: number;
    /** Issuer addresses confirmed missing on-chain (gone/merged). */
    missingIssuers?: ReadonlySet<string>;
  } = {}
): LiquidityPoolPosition {
  const base: LiquidityPoolPosition = {
    poolId: share.poolId,
    shares: share.shares,
    sharesStroops: share.sharesStroops,
    limit: share.limit,
    status: "unavailable",
    reserves: [],
    holdsAllShares: false,
    warnings: [],
    poolFetchedAt: options.poolFetchedAt,
  };
  if (!pool) {
    return {
      ...base,
      unavailableReason:
        options.unavailableReason ??
        "Pool details are unavailable right now, so the underlying reserves are unknown.",
    };
  }

  const totalSharesStroops = parsePoolAmountStroops(pool.total_shares ?? "");
  if (totalSharesStroops === null || !Array.isArray(pool.reserves)) {
    return {
      ...base,
      unavailableReason:
        "Pool details came back in an unexpected shape, so the underlying reserves are unknown.",
    };
  }

  const warnings: string[] = [];
  const skew = share.sharesStroops > totalSharesStroops && totalSharesStroops > 0n;
  if (skew) {
    warnings.push(
      "Your share balance is higher than the pool's total shares in this snapshot — " +
        "the account and pool data were fetched at different moments, so underlying " +
        "amounts are capped at the pool's reserves. Refresh to reconcile."
    );
  }
  if (totalSharesStroops === 0n && share.sharesStroops > 0n) {
    warnings.push(
      "The pool reports zero total shares while you hold shares — the snapshots " +
        "disagree, so underlying amounts cannot be computed yet. Refresh to reconcile."
    );
  }

  const reserves: PoolReservePosition[] = [];
  for (const reserve of pool.reserves) {
    const asset = parsePoolAsset(reserve.asset ?? "");
    const reserveStroops = parsePoolAmountStroops(reserve.amount ?? "");
    if (reserveStroops === null) {
      warnings.push(
        `The ${asset.isNative ? "XLM" : asset.code} reserve amount could not be read, so its underlying equivalent is unknown.`
      );
      continue;
    }
    const underlyingStroops = proRataUnderlyingStroops(
      reserveStroops,
      share.sharesStroops,
      totalSharesStroops
    );
    reserves.push({
      asset,
      reserve: stroopsToAmount(reserveStroops),
      reserveStroops,
      underlying: stroopsToAmount(underlyingStroops),
      underlyingStroops,
      roundsToZero:
        share.sharesStroops > 0n && reserveStroops > 0n && underlyingStroops === 0n,
    });
    if (!asset.isNative && !asset.issuer) {
      warnings.push(
        `The ${asset.code} reserve has no readable issuer, so that side of the pool cannot be verified.`
      );
    } else if (asset.issuer && options.missingIssuers?.has(asset.issuer)) {
      warnings.push(
        `The issuer of ${asset.code} (${asset.issuer.slice(0, 8)}…) was not found on ` +
          "the network — it may be gone or merged. The reserve is shown as reported, " +
          "but that asset may no longer be redeemable or tradeable."
      );
    }
  }

  return {
    ...base,
    status: "ready",
    feeBp: pool.fee_bp,
    feeTier: typeof pool.fee_bp === "number" ? formatFeeTier(pool.fee_bp) : undefined,
    totalShares: stroopsToAmount(totalSharesStroops),
    totalSharesStroops,
    reserves,
    sharePercent: formatSharePercent(share.sharesStroops, totalSharesStroops),
    holdsAllShares: totalSharesStroops > 0n && share.sharesStroops === totalSharesStroops,
    warnings,
    poolLastModifiedLedger: pool.last_modified_ledger,
  };
}

/**
 * Combined exposure per asset: direct balance plus pool underlying.
 * Pool shares themselves are never added as if they were the reserve
 * asset, so nothing is double-counted. Positions in multiple pools
 * for the same pair contribute their underlying to the same asset
 * total while remaining separate positions.
 */
export function combinedExposure(
  directBalances: readonly DirectBalanceInput[],
  positions: readonly LiquidityPoolPosition[]
): CombinedExposure[] {
  const byKey = new Map<string, { asset: PoolAsset; direct: bigint; viaPools: bigint }>();
  const entryFor = (asset: PoolAsset) => {
    const key = asset.isNative ? "native" : `${asset.code}:${asset.issuer ?? ""}`;
    let entry = byKey.get(key);
    if (!entry) {
      entry = { asset, direct: 0n, viaPools: 0n };
      byKey.set(key, entry);
    }
    return entry;
  };

  for (const balance of directBalances) {
    const stroops = parsePoolAmountStroops(balance.total);
    if (stroops === null) continue;
    const asset: PoolAsset =
      balance.assetCode === "native"
        ? { code: "native", issuer: null, isNative: true }
        : {
            code: balance.assetCode,
            issuer: balance.assetIssuer ?? null,
            isNative: false,
          };
    entryFor(asset).direct += stroops;
  }
  for (const position of positions) {
    for (const reserve of position.reserves) {
      entryFor(reserve.asset).viaPools += reserve.underlyingStroops;
    }
  }

  return [...byKey.values()]
    .filter((entry) => entry.viaPools > 0n)
    .map((entry) => ({
      asset: entry.asset,
      direct: stroopsToAmount(entry.direct),
      viaPools: stroopsToAmount(entry.viaPools),
      combined: stroopsToAmount(entry.direct + entry.viaPools),
    }))
    .sort((a, b) => {
      if (a.asset.isNative !== b.asset.isNative) return a.asset.isNative ? -1 : 1;
      return a.asset.code === b.asset.code
        ? (a.asset.issuer ?? "").localeCompare(b.asset.issuer ?? "")
        : a.asset.code.localeCompare(b.asset.code);
    });
}

/** Fetches separated by more than this may straddle a balance change. */
export const POOL_SNAPSHOT_SKEW_MS = 60_000;

async function fetchPoolRecord(poolId: string): Promise<RawLiquidityPoolRecord> {
  return withReadRetry(() =>
    withTimeout(horizon.liquidityPools().liquidityPoolId(poolId).call())
  ) as Promise<RawLiquidityPoolRecord>;
}

async function issuerExists(issuer: string): Promise<boolean | null> {
  try {
    await withReadRetry(() => withTimeout(horizon.accounts().accountId(issuer).call()));
    return true;
  } catch (error) {
    if (horizonStatus(error) === 404) return false;
    return null; // unknown — never warn on a transient failure
  }
}

/**
 * Fetch pool details for every pool-share balance in the account and
 * build display-ready positions. Each pool fails independently: a
 * failed fetch still shows the share balance with underlying unknown.
 * Reserve issuers are checked for existence so a gone issuer renders
 * with a warning instead of looking like an ordinary asset.
 */
export async function fetchLiquidityPoolPositions(
  account: { balances: readonly unknown[] },
  options: {
    accountFetchedAt?: number | null;
    now?: () => number;
    /** Set false to skip issuer-existence checks (fixtures/offline). */
    checkIssuers?: boolean;
  } = {}
): Promise<LiquidityPoolPositionsResult> {
  const now = options.now ?? Date.now;
  const shares = getPoolShareBalances(account);
  const poolsFetchedAt = now();

  const records = await Promise.all(
    shares.map(async (share) => {
      try {
        return { share, pool: await fetchPoolRecord(share.poolId), error: null };
      } catch {
        return { share, pool: null, error: "unavailable" as const };
      }
    })
  );

  const missingIssuers = new Set<string>();
  if (options.checkIssuers !== false) {
    const issuers = new Set<string>();
    for (const { pool } of records) {
      for (const reserve of pool?.reserves ?? []) {
        const asset = parsePoolAsset(reserve.asset ?? "");
        if (asset.issuer) issuers.add(asset.issuer);
      }
    }
    await Promise.all(
      [...issuers].map(async (issuer) => {
        if ((await issuerExists(issuer)) === false) missingIssuers.add(issuer);
      })
    );
  }

  const positions = records.map(({ share, pool, error }) =>
    buildPoolPosition(share, pool, {
      poolFetchedAt: poolsFetchedAt,
      missingIssuers,
      unavailableReason: error
        ? "Pool details could not be loaded from Horizon, so the underlying reserves are unknown. Your share balance is shown as reported."
        : undefined,
    })
  );

  const accountFetchedAt = options.accountFetchedAt ?? null;
  const snapshotSkew =
    positions.some((p) => p.warnings.some((w) => w.includes("snapshot"))) ||
    (accountFetchedAt !== null &&
      Math.abs(poolsFetchedAt - accountFetchedAt) > POOL_SNAPSHOT_SKEW_MS &&
      positions.length > 0);

  return { positions, accountFetchedAt, poolsFetchedAt, snapshotSkew };
}
