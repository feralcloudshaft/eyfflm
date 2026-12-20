// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
"use client";

import { useEffect, useMemo, useState } from "react";

import { AddressFingerprint } from "./AddressFingerprint";
import { Badge } from "./ui/Badge";
import { Card, CardTitle } from "./ui/Card";
import type { Balance } from "../lib/stellar/account";
import {
  combinedExposure,
  fetchLiquidityPoolPositions,
  getPoolShareBalances,
  type LiquidityPoolPosition,
  type LiquidityPoolPositionsResult,
  type PoolAsset,
} from "../lib/stellar/liquidity-pools";

function assetLabel(asset: PoolAsset): string {
  return asset.isNative ? "XLM" : asset.code;
}

/**
 * Load pool positions for the account snapshot. Share balances render
 * immediately from account data; pool details enrich them async and
 * fail independently (underlying unknown, never a blank row).
 */
export function useLiquidityPoolPositions(
  account: { balances: readonly unknown[] } | null,
  accountFetchedAt: number | null
): { result: LiquidityPoolPositionsResult | null; loading: boolean } {
  const shares = useMemo(() => (account ? getPoolShareBalances(account) : []), [account]);
  const sharesKey = shares.map((s) => `${s.poolId}:${s.shares}`).join("|");
  const fetchKey = `${sharesKey}@${accountFetchedAt ?? ""}`;
  const [loaded, setLoaded] = useState<{
    key: string;
    result: LiquidityPoolPositionsResult | null;
  } | null>(null);

  useEffect(() => {
    if (!account || shares.length === 0) return;
    let alive = true;
    fetchLiquidityPoolPositions(account, { accountFetchedAt })
      .then((result) => {
        if (alive) setLoaded({ key: fetchKey, result });
      })
      .catch(() => {
        // fetchLiquidityPoolPositions already degrades per-pool; this
        // guard only keeps an unexpected failure from blanking shares.
        if (alive) setLoaded({ key: fetchKey, result: null });
      });
    return () => {
      alive = false;
    };
    // sharesKey captures pool ids + share amounts; account identity
    // changes on every refresh, which is exactly when pools refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, sharesKey, accountFetchedAt]);

  if (shares.length === 0) return { result: null, loading: false };
  return {
    result: loaded?.result ?? null,
    loading: loaded?.key !== fetchKey,
  };
}

function PositionRow({ position }: { position: LiquidityPoolPosition }) {
  const pair =
    position.reserves.length > 0
      ? position.reserves.map((r) => assetLabel(r.asset)).join(" / ")
      : "Liquidity pool";
  return (
    <li className="rounded-xl border border-blush-200 bg-blush-50/50 px-3 py-3 dark:border-blush-800 dark:bg-blush-900/50">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-ink dark:text-ink-dark">
          {pair} pool shares
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="blush">Pool position</Badge>
          {position.feeTier && <Badge tone="neutral">{position.feeTier} fee</Badge>}
          {position.holdsAllShares && <Badge tone="success">100% of pool</Badge>}
        </div>
      </div>
      <p className="mt-1 break-all font-mono text-xs text-dim dark:text-dim-dark">
        Pool {position.poolId}
      </p>
      <p className="mt-1 text-sm text-ink dark:text-ink-dark">
        {position.shares} shares
        {position.sharePercent ? ` (${position.sharePercent} of the pool)` : ""}
        {position.sharesStroops === 0n ? " — empty pool-share trustline" : ""}
      </p>

      {position.status === "unavailable" ? (
        <p className="mt-1 text-sm text-dim dark:text-dim-dark" role="status">
          Underlying reserves unknown. {position.unavailableReason}
        </p>
      ) : (
        <ul className="mt-2 space-y-2">
          {position.reserves.map((reserve) => (
            <li
              key={`${reserve.asset.code}:${reserve.asset.issuer ?? "native"}`}
              className="text-sm"
            >
              <span className="font-medium text-ink dark:text-ink-dark">
                ≈ {reserve.underlying} {assetLabel(reserve.asset)}
              </span>{" "}
              <span className="text-dim dark:text-dim-dark">
                underlying (pool reserve {reserve.reserve} {assetLabel(reserve.asset)})
              </span>
              {reserve.roundsToZero && (
                <span className="text-dim dark:text-dim-dark">
                  {" "}
                  — your dust share amount rounds to zero at stroop precision; the
                  remainder stays in the pool.
                </span>
              )}
              {reserve.asset.issuer && (
                <AddressFingerprint
                  address={reserve.asset.issuer}
                  compact
                  className="max-w-[13rem]"
                />
              )}
            </li>
          ))}
        </ul>
      )}

      {position.warnings.map((warning) => (
        <p key={warning} className="mt-2 text-sm text-danger" role="alert">
          {warning}
        </p>
      ))}
    </li>
  );
}

/**
 * Read-only liquidity-pool share positions (issue #50), shared by the
 * balance list and the trustlines page. Shares are explained as a
 * claim on pool reserves — not as spendable reserve assets — and
 * combined exposure adds direct balances to pool underlying only.
 */
export function LiquidityPoolPositions({
  result,
  directBalances,
  loading = false,
}: {
  result: LiquidityPoolPositionsResult | null;
  directBalances: readonly Balance[];
  loading?: boolean;
}) {
  if (!result || result.positions.length === 0) return null;
  const exposure = combinedExposure(directBalances, result.positions);
  return (
    <Card>
      <CardTitle>Liquidity pool positions</CardTitle>
      <p className="text-sm text-dim dark:text-dim-dark">
        Pool shares are a claim on a slice of each pool&apos;s reserves, not ordinary
        assets you can send. The underlying amounts below are your pro-rata share of those
        reserves, rounded down to the stroop — any remainder stays in the pool. Nyx shows
        these read-only; depositing and withdrawing are not supported here.
      </p>
      <p className="mt-2 text-xs text-dim dark:text-dim-dark" role="status">
        {loading
          ? "Refreshing pool details…"
          : `Pool details as of ${new Date(result.poolsFetchedAt).toLocaleTimeString()}` +
            (result.accountFetchedAt
              ? `; account balances as of ${new Date(result.accountFetchedAt).toLocaleTimeString()}.`
              : ".")}
        {result.snapshotSkew
          ? " Account and pool snapshots may be out of step — refresh to reconcile."
          : ""}
      </p>
      <ul className="mt-3 space-y-3">
        {result.positions.map((position) => (
          <PositionRow key={position.poolId} position={position} />
        ))}
      </ul>
      {exposure.length > 0 && (
        <div className="mt-4 border-t border-blush-200 pt-3 dark:border-blush-800">
          <h3 className="text-sm font-medium text-ink dark:text-ink-dark">
            Combined exposure
          </h3>
          <p className="mt-1 text-xs text-dim dark:text-dim-dark">
            Direct balance plus pool underlying. Shares themselves are not counted as the
            reserve asset, so nothing is double-counted.
          </p>
          <ul className="mt-2 space-y-1">
            {exposure.map((entry) => (
              <li
                key={`${entry.asset.code}:${entry.asset.issuer ?? "native"}`}
                className="flex flex-wrap items-baseline justify-between gap-2 text-sm"
              >
                <span className="text-ink dark:text-ink-dark">
                  {assetLabel(entry.asset)}
                  {entry.asset.issuer ? (
                    <span className="text-dim dark:text-dim-dark">
                      {" "}
                      ({entry.asset.issuer.slice(0, 8)}…)
                    </span>
                  ) : null}
                </span>
                <span className="text-dim dark:text-dim-dark">
                  {entry.direct} direct + {entry.viaPools} via pools ={" "}
                  <span className="font-medium text-ink dark:text-ink-dark">
                    {entry.combined} {assetLabel(entry.asset)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
