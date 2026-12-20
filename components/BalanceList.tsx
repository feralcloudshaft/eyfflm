"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import { Card, CardTitle } from "./ui/Card";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { Input } from "./ui/Input";
import { ExternalLink } from "./ui/ExternalLink";
import { AssetDetail } from "./AssetDetail";
import {
  LiquidityPoolPositions,
  useLiquidityPoolPositions,
} from "./LiquidityPoolPositions";
import { HideZeroToggle, PinToggle } from "./AssetPreferenceControls";
import { useWallet } from "./WalletProvider";
import {
  compareAmounts,
  stroopsToAmount,
  subtractAmounts,
} from "../lib/stellar/validation";
import { friendbotAccountUrl, stellarConfig } from "../lib/stellar/config";
import type { Balance } from "../lib/stellar/account";
import { useConnectivity } from "./ConnectivityProvider";
import { applyHideZero, assetKeyOf, orderBalances } from "../lib/assets/preferences";
import { useAssetPreferences } from "./useAssetPreferences";
import { MIN_REFRESH_INTERVAL_MS } from "../lib/stellar/client";
import {
  confirmFriendbotFunding,
  FRIENDBOT_MESSAGES,
  requestFriendbotFunding,
  type FriendbotOutcome,
} from "../lib/stellar/friendbot";
import { deriveAccountLifecycle } from "../lib/stellar/lifecycle";
import { copyText } from "../lib/clipboard";
import { ESTIMATED_BASE_RESERVE_STROOPS } from "../lib/stellar/reserves";
import {
  assetMetadataKey,
  loadAssetMetadata,
  type AssetMetadata,
} from "../lib/stellar/asset-metadata";
import {
  assetKey,
  createHorizonOrderbookTransport,
  DEFAULT_STALE_AFTER_MS,
  formatDisplayValue,
  MIN_PRICE_REFRESH_INTERVAL_MS,
  ValuationStore,
  valuatePortfolio,
  type ValuationView,
} from "../lib/stellar/valuation";
import {
  createContractWatchlistStore,
  truncateContractId,
  type ContractWatchlistStore,
  type WatchlistEntry,
} from "../lib/soroban/assets";
import {
  fetchContractBalances,
  type ContractBalanceResult,
} from "../lib/soroban/balances";

type FundingState = "idle" | "requesting" | "confirming" | "funded" | "failed";

/** Confirming polls, one per minimum refresh interval, then stops. */
const MAX_CONFIRM_POLLS = 6;

/**
 * Async issuer-metadata enrichment (issue #45). Rendering never waits on
 * this: rows render bare (code+issuer) and gain issuer-declared
 * name/description/logo only when the stellar.toml lookup resolves.
 * Failures degrade to the bare row; expired-cache results arrive with
 * `stale` set and are labelled as such below.
 */
function useAssetMetadata(assets: { code: string; issuer: string }[]) {
  const [metadata, setMetadata] = useState<Map<string, AssetMetadata>>(new Map());
  const key = assets.map((a) => `${a.code}:${a.issuer}`).join(",");
  const [previousKey, setPreviousKey] = useState(key);
  if (previousKey !== key) {
    // Asset set changed: drop old enrichment rather than risk showing one
    // asset's metadata against another while the refetch is in flight.
    setPreviousKey(key);
    setMetadata(new Map());
  }
  useEffect(() => {
    if (key === "") return;
    let alive = true;
    const requested = key.split(",").map((pair) => {
      const [code, issuer] = pair.split(":");
      return { code, issuer };
    });
    loadAssetMetadata(requested)
      .then((loaded) => {
        if (alive) setMetadata(loaded);
      })
      .catch(() => undefined); // enrichment is optional; bare rows stand
    return () => {
      alive = false;
    };
  }, [key]);
  return metadata;
}

/**
 * Issuer-declared metadata for one row, as plain text only. The
 * code+issuer above it remains the asset's identity; this is labelled
 * unverified with its source domain, and stale cache is labelled stale.
 */
function AssetMetadataDetails({
  metadata,
  code,
}: {
  metadata?: AssetMetadata;
  code: string;
}) {
  const [failedImageSrc, setFailedImageSrc] = useState<string | null>(null);
  if (!metadata) return null;
  const showImage = metadata.imageUrl && failedImageSrc !== metadata.imageUrl;
  return (
    <div className="mt-1 flex items-start gap-2">
      {showImage && (
        // Plain <img>, not next/image: the URL is issuer-declared at
        // runtime (already validated HTTPS + same registrable domain in
        // lib/stellar/asset-metadata.ts), so it cannot be allowlisted in
        // next.config, and the optimizer must not proxy it.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={metadata.imageUrl}
          alt={`${metadata.name ?? code} logo (issuer-declared)`}
          width={32}
          height={32}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailedImageSrc(metadata.imageUrl ?? null)}
          className="h-8 w-8 shrink-0 rounded object-contain"
        />
      )}
      <div className="min-w-0">
        {metadata.name && (
          <p className="text-xs font-medium text-ink dark:text-ink-dark">
            {metadata.name}
          </p>
        )}
        {metadata.description && (
          <p className="text-xs text-dim dark:text-dim-dark">{metadata.description}</p>
        )}
        {(metadata.organizationName || metadata.organizationDescription) && (
          <p className="text-xs text-dim dark:text-dim-dark">
            Organisation:{" "}
            {[metadata.organizationName, metadata.organizationDescription]
              .filter(Boolean)
              .join(" — ")}
          </p>
        )}
        <p className="text-xs text-dim dark:text-dim-dark">
          Issuer-declared via {metadata.homeDomain} — unverified
          {metadata.stale ? " · cached copy, refresh failed (stale)" : ""}
        </p>
      </div>
    </div>
  );
}

type ContractRowState = ContractBalanceResult | "loading";

/**
 * Contract assets (issue #68): Soroban token balances for the user's own
 * local watchlist, read by simulation only.
 *
 * Deliberately separated from the trustline balances above: these are not
 * trustlines, hold no reserve, and do not affect the minimum balance.
 * Symbol/name are contract-reported and unverified (a contract can claim
 * any symbol), so the contract id is always shown — truncated, with a
 * copy button for the full id. The watchlist starts empty; Nyx suggests
 * and endorses no token. Failures are per-row: one bad/archived contract
 * shows an inline error while the others still load.
 */
function ContractAssetsSection({ publicKey }: { publicKey: string | null }) {
  const storeRef = useRef<ContractWatchlistStore | null>(null);
  const [entries, setEntries] = useState<WatchlistEntry[]>([]);
  const [rows, setRows] = useState<Record<string, ContractRowState>>({});
  const [storageWarning, setStorageWarning] = useState("");
  const [newContractId, setNewContractId] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [copyMessage, setCopyMessage] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [cooldown, setCooldown] = useState(false);
  // Bumped on account change/unmount so a slow simulation for a previous
  // account can never write its result into the current view.
  const generationRef = useRef(0);
  const activeLoadsRef = useRef(0);
  const lastLoadStartedRef = useRef(0);
  const cooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(
    async (contractIds: string[]) => {
      if (!publicKey || contractIds.length === 0) return;
      const generation = generationRef.current;
      lastLoadStartedRef.current = Date.now();
      activeLoadsRef.current++;
      setRefreshing(true);
      setRows((prev) => {
        const next = { ...prev };
        for (const id of contractIds) next[id] = "loading";
        return next;
      });
      try {
        await fetchContractBalances(publicKey, contractIds, {
          onResult: (result) => {
            if (generationRef.current !== generation) return;
            setRows((prev) => ({ ...prev, [result.contractId]: result }));
          },
        });
      } catch {
        // fetchContractBalances isolates per-contract failures into error
        // results; a rejection here would be a programming error, and the
        // rows are reset below rather than left as skeletons forever.
        if (generationRef.current === generation) {
          setRows((prev) => {
            const next = { ...prev };
            for (const id of contractIds) {
              if (next[id] === "loading") delete next[id];
            }
            return next;
          });
        }
      } finally {
        activeLoadsRef.current--;
        if (activeLoadsRef.current === 0) setRefreshing(false);
      }
    },
    [publicKey]
  );

  // Load the watchlist from localStorage after mount (external system;
  // reading it during render would mismatch the server-rendered empty
  // list), then check balances. Re-runs when the account changes.
  useEffect(() => {
    const generation = generationRef;
    generation.current++;
    if (!storeRef.current) storeRef.current = createContractWatchlistStore();
    const store = storeRef.current;
    const list = store.list();
    setEntries(list);
    setStorageWarning(store.warning());
    setRows({});
    void load(list.map((entry) => entry.contractId));
    return () => {
      generation.current++;
    };
  }, [load]);

  useEffect(
    () => () => {
      if (cooldownTimerRef.current) clearTimeout(cooldownTimerRef.current);
    },
    []
  );

  function refresh() {
    // Refresh respects the same minimum interval as Horizon polling:
    // each contract costs several simulations, so no refresh spam.
    const waitMs = lastLoadStartedRef.current + MIN_REFRESH_INTERVAL_MS - Date.now();
    if (waitMs > 0) {
      setCooldown(true);
      if (cooldownTimerRef.current) clearTimeout(cooldownTimerRef.current);
      cooldownTimerRef.current = setTimeout(() => setCooldown(false), waitMs);
      return;
    }
    setCooldown(false);
    void load(entries.map((entry) => entry.contractId));
  }

  function addContract(event: FormEvent) {
    event.preventDefault();
    if (!storeRef.current) storeRef.current = createContractWatchlistStore();
    try {
      const list = storeRef.current.add(newContractId);
      const added = list.find((entry) => entry.contractId === newContractId.trim());
      setEntries(list);
      setStorageWarning(storeRef.current.warning());
      setNewContractId("");
      setAddError(null);
      // Only the new contract is checked; existing rows keep their values.
      if (added) void load([added.contractId]);
    } catch (error) {
      setAddError(
        error instanceof Error ? error.message : "That contract id could not be added."
      );
    }
  }

  function removeContract(contractId: string) {
    if (!storeRef.current) storeRef.current = createContractWatchlistStore();
    setEntries(storeRef.current.remove(contractId));
    setStorageWarning(storeRef.current.warning());
    setRows((prev) => {
      const next = { ...prev };
      delete next[contractId];
      return next;
    });
  }

  async function copyContractId(contractId: string) {
    try {
      const result = await copyText(contractId);
      if (result.status !== "copied") throw new Error("no clipboard");
      setCopyMessage(`Copied contract id ${truncateContractId(contractId)}.`);
    } catch {
      setCopyMessage(`Copy failed. Full contract id: ${contractId}`);
    }
  }

  return (
    <div className="mt-5 border-t border-blush-200 pt-4 dark:border-blush-800">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold text-ink dark:text-ink-dark">
          Contract assets
        </h3>
        {entries.length > 0 && (
          <button
            type="button"
            disabled={refreshing || !publicKey}
            onClick={refresh}
            className="inline-flex min-h-[var(--nyx-control-min-height)] items-center text-xs font-medium text-blush-700 underline underline-offset-2 hover:text-blush-600 disabled:opacity-50"
          >
            {refreshing ? "Checking…" : "Refresh contract balances"}
          </button>
        )}
      </div>
      <p className="mt-1 text-xs text-dim dark:text-dim-dark">
        Balances held in Soroban token contracts you chose to watch, read by simulation
        only — nothing is signed or submitted. These are not trustlines: no XLM reserve is
        held or deducted for them, and they do not affect your minimum balance. Symbol and
        name are reported by each contract and unverified, so always check the contract
        id.
      </p>
      {cooldown && (
        <p className="mt-1 text-xs text-dim dark:text-dim-dark" role="status">
          Please wait a few seconds between contract-balance refreshes.
        </p>
      )}
      {storageWarning && (
        <p className="mt-1 text-xs text-dim dark:text-dim-dark" role="status">
          {storageWarning}
        </p>
      )}
      {copyMessage && (
        <p className="mt-1 break-all text-xs text-dim dark:text-dim-dark" role="status">
          {copyMessage}
        </p>
      )}

      {entries.length === 0 ? (
        <p className="mt-3 text-sm text-dim dark:text-dim-dark">
          No contract assets watched yet. Add a Soroban token contract id below to see its
          balance here. Nyx does not suggest or endorse any token.
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-blush-200 dark:divide-blush-800">
          {entries.map((entry) => {
            const row = rows[entry.contractId];
            const truncated = truncateContractId(entry.contractId);
            const symbol = row && row !== "loading" ? row.symbol : undefined;
            const name = row && row !== "loading" ? row.name : undefined;
            return (
              <li key={entry.contractId} className="py-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-ink dark:text-ink-dark">
                        {symbol ?? "Contract token"}
                      </span>
                      <Badge tone="neutral">Soroban contract</Badge>
                      {row && row !== "loading" && row.status === "error" && (
                        <Badge tone="danger">Couldn&apos;t load</Badge>
                      )}
                    </div>
                    {name && name !== symbol && (
                      <p className="mt-0.5 text-xs text-dim dark:text-dim-dark">
                        {name} (contract-reported, unverified)
                      </p>
                    )}
                    <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-dim dark:text-dim-dark">
                      <span
                        className="font-mono"
                        title={entry.contractId}
                        aria-label={`Contract id ${entry.contractId}`}
                      >
                        {truncated}
                      </span>
                      <button
                        type="button"
                        onClick={() => void copyContractId(entry.contractId)}
                        aria-label={`Copy full contract id ${truncated}`}
                        className="inline-flex min-h-[var(--nyx-control-min-height)] items-center font-medium text-blush-700 underline underline-offset-2 hover:text-blush-600"
                      >
                        Copy
                      </button>
                    </p>
                    <p className="text-xs text-dim dark:text-dim-dark">
                      via Soroban contract — not a trustline
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    {row === "loading" ? (
                      <div
                        role="status"
                        aria-label={`Loading balance for contract ${truncated}`}
                      >
                        <div
                          aria-hidden="true"
                          className="ml-auto h-4 w-24 animate-pulse rounded bg-blush-100 dark:bg-blush-800"
                        />
                        <div
                          aria-hidden="true"
                          className="ml-auto mt-1 h-3 w-16 animate-pulse rounded bg-blush-100 dark:bg-blush-800"
                        />
                        <span className="sr-only">Loading contract balance…</span>
                      </div>
                    ) : row?.status === "ok" ? (
                      <>
                        <p className="break-all text-sm font-medium text-ink dark:text-ink-dark">
                          {row.formattedBalance ?? row.rawBalance}
                          {symbol ? ` ${symbol}` : ""}
                          {row.formattedBalance === null ? " (raw units)" : ""}
                        </p>
                        {row.formattedBalance !== null && row.decimals !== undefined && (
                          <p className="text-xs text-dim dark:text-dim-dark">
                            {row.rawBalance} raw units · {row.decimals} decimals
                          </p>
                        )}
                      </>
                    ) : row?.status === "error" ? (
                      <p className="max-w-xs text-left text-xs text-danger dark:text-danger-dark">
                        {row.message}
                      </p>
                    ) : (
                      <p className="text-xs text-dim dark:text-dim-dark">
                        {publicKey
                          ? "Balance not checked yet."
                          : "Unlock your account to check this balance."}
                      </p>
                    )}
                    <button
                      type="button"
                      onClick={() => removeContract(entry.contractId)}
                      aria-label={`Remove contract ${truncated} from watchlist`}
                      className="inline-flex min-h-[var(--nyx-control-min-height)] items-center text-xs font-medium text-blush-700 underline underline-offset-2 hover:text-blush-600"
                    >
                      Remove
                    </button>
                  </div>
                </div>
                {row &&
                  row !== "loading" &&
                  row.status === "ok" &&
                  row.warnings.length > 0 && (
                    <ul className="mt-1 space-y-0.5">
                      {row.warnings.map((warning) => (
                        <li key={warning} className="text-xs text-dim dark:text-dim-dark">
                          {warning}
                        </li>
                      ))}
                    </ul>
                  )}
              </li>
            );
          })}
        </ul>
      )}

      <form onSubmit={addContract} className="mt-3 flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1">
          <Input
            label="Watch a contract (C-address)"
            placeholder="C…"
            value={newContractId}
            onChange={(event) => {
              setNewContractId(event.target.value);
              setAddError(null);
            }}
            error={addError ?? undefined}
            hint="Stored only in this browser. Adding a contract creates no trustline."
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <Button type="submit" variant="secondary">
          Add contract
        </Button>
      </form>
    </div>
  );
}

/**
 * Balances dashboard card: XLM and issued assets, with the reserved XLM
 * explained so users know why spendable is lower than total.
 */
export function BalanceList({
  previouslyFunded: previouslyFundedProp,
}: {
  /** Dashboard-coordinated "was funded this view" (merged detection). */
  previouslyFunded?: boolean;
} = {}) {
  const {
    account,
    balances,
    reserve,
    notFunded,
    publicKey,
    status,
    error,
    refresh,
    walletStatus,
    watcherNotice,
    fetchedAt,
  } = useWallet();
  const { prefs, togglePin, setHideZero } = useAssetPreferences(publicKey);
  const { snapshot, checkNow } = useConnectivity();
  const staleLabel = fetchedAt
    ? `Balances shown were last updated at ${new Date(fetchedAt).toLocaleTimeString()}.`
    : "Balances may be out of date.";
  const connectivityBlocked =
    snapshot.state === "offline" ||
    (snapshot.state === "degraded" && snapshot.reason !== "slow");
  const showStale = status === "error" || connectivityBlocked;
  const retry = () => {
    if (snapshot.state !== "online") checkNow();
    void refresh();
  };
  const [funding, setFunding] = useState<FundingState>("idle");
  const [message, setMessage] = useState<string | null>(null);
  // Merged-while-viewing: Horizon 404 alone cannot distinguish a merge
  // from a never-funded account, so remember (this unlocked view only)
  // that the account was funded. Reset on lock below.
  const [wasFunded, setWasFunded] = useState(false);
  const [selectedAsset, setSelectedAsset] = useState<Balance | null>(null);
  const [valuationView, setValuationView] = useState<ValuationView | null>(null);
  const assetSignatureRef = useRef("");
  const valuationEnabled = stellarConfig.name === "testnet";
  const valuationCurrency = "XLM";
  const valuationPrecision = 7;
  const valuationStore = useMemo(
    () =>
      new ValuationStore({
        transport: createHorizonOrderbookTransport({
          horizonUrl: stellarConfig.horizonUrl,
        }),
        network: stellarConfig.name,
        refreshIntervalMs: MIN_PRICE_REFRESH_INTERVAL_MS,
        staleAfterMs: DEFAULT_STALE_AFTER_MS,
      }),
    []
  );
  const aliveRef = useRef(true);
  const busyRef = useRef(false);
  const runRef = useRef(0);
  const notFundedRef = useRef(notFunded);

  // Polling stops on unmount and on lock: both flip this off, and every
  // wait below checks it before refreshing again.
  useEffect(() => {
    notFundedRef.current = notFunded;
    if (!notFunded && (reserve !== null || balances.length > 0)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- recording observed funded state for merged detection
      setWasFunded(true);
    }
  }, [notFunded, reserve, balances.length]);

  useEffect(() => {
    aliveRef.current = walletStatus === "unlocked";
    if (walletStatus !== "unlocked") {
      // Lock resets the funding flow, so unlocking again starts clean
      // instead of showing a stale waiting or failed state. Bumping the
      // run number also stops any request still in flight from writing
      // its result into the next session.
      runRef.current++;
      busyRef.current = false;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset on lock, an external session change
      setFunding("idle");
      setMessage(null);
      setWasFunded(false);
    }
    return () => {
      aliveRef.current = false;
    };
  }, [walletStatus]);

  // Valuation refresh respects visibility and the store's rate limit. A
  // failed refresh keeps the last snapshot, labelled stale.
  useEffect(() => {
    if (walletStatus !== "unlocked" || !publicKey || !valuationEnabled) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset on lock/network change
      setValuationView(null);
      return;
    }
    valuationStore.setNetwork(stellarConfig.name);
    const assets = balances.map((b) => ({
      assetCode: b.assetCode,
      assetIssuer: b.assetIssuer,
    }));
    if (assets.length === 0) {
      setValuationView(null);
      return;
    }
    const signature = assets.map(assetKey).sort().join("|");
    let pendingForce = signature !== assetSignatureRef.current;
    assetSignatureRef.current = signature;
    let cancelled = false;
    const apply = () => {
      if (!cancelled) setValuationView(valuationStore.getView());
    };
    const refreshIfVisible = async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      apply();
      const force = pendingForce;
      pendingForce = false;
      await valuationStore.refresh(assets, { visible: true, force });
      apply();
    };
    void refreshIfVisible();
    const timer = setInterval(() => {
      void refreshIfVisible();
    }, 10_000);
    const onVisibility = () => {
      if (typeof document !== "undefined" && !document.hidden) void refreshIfVisible();
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      cancelled = true;
      clearInterval(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [balances, publicKey, walletStatus, valuationEnabled, valuationStore]);

  const portfolio = useMemo(
    () =>
      valuatePortfolio({
        balances,
        quotes: valuationView?.snapshot?.quotes ?? null,
        currency: valuationCurrency,
        precision: valuationPrecision,
      }),
    [balances, valuationView]
  );

  async function confirmFunded(run: number) {
    setFunding("confirming");
    const funded = await confirmFriendbotFunding({
      refresh,
      isFunded: () => !notFundedRef.current,
      isHidden: () => typeof document !== "undefined" && document.hidden,
      isActive: () => aliveRef.current && runRef.current === run,
      wait: () => new Promise((resolve) => setTimeout(resolve, MIN_REFRESH_INTERVAL_MS)),
      maxPolls: MAX_CONFIRM_POLLS,
    });
    if (!aliveRef.current || runRef.current !== run) return;
    if (funded) {
      setFunding("funded");
    } else {
      setFunding("failed");
      setMessage(
        "Friendbot answered, but the balance has not shown up yet. " +
          "Horizon can lag a little. Wait, then try again."
      );
    }
  }

  async function fund() {
    if (!publicKey || busyRef.current) return; // double-click guard
    busyRef.current = true;
    const run = ++runRef.current;
    setFunding("requesting");
    setMessage(null);
    try {
      const outcome: FriendbotOutcome = await requestFriendbotFunding(publicKey);
      if (!aliveRef.current || runRef.current !== run) return;
      setMessage(FRIENDBOT_MESSAGES[outcome]);
      if (outcome === "funded" || outcome === "already-funded") {
        await confirmFunded(run);
      } else {
        setFunding("failed");
      }
    } finally {
      if (runRef.current === run) busyRef.current = false;
    }
  }

  const poolPositions = useLiquidityPoolPositions(account, fetchedAt);

  const assetMetadata = useAssetMetadata(
    balances
      .filter((b) => b.assetCode !== "native" && b.assetIssuer)
      .map((b) => ({ code: b.assetCode, issuer: b.assetIssuer! }))
  );

  const lifecycle = deriveAccountLifecycle({
    notFunded,
    accountKnown: reserve !== null || balances.length > 0,
    previouslyFunded: previouslyFundedProp ?? wasFunded,
    balances,
    reserve,
    // Unfunded accounts have no reserve breakdown yet; the labelled
    // estimated fallback from reserves.ts is the only figure shown.
    baseReserveStroops:
      reserve?.breakdown?.baseReserveStroops ?? ESTIMATED_BASE_RESERVE_STROOPS,
    baseReserveEstimated: reserve ? reserve.estimated : true,
    networkName: stellarConfig.name,
    friendbotAvailable: Boolean(stellarConfig.friendbotUrl),
  });

  if (notFunded && publicKey) {
    const busy = funding === "requesting" || funding === "confirming";
    const merged = lifecycle.state === "merged-closed";
    return (
      <Card>
        <CardTitle>Balance</CardTitle>
        {watcherNotice && (
          <p className="mb-2 text-xs text-dim dark:text-dim-dark" role="status">
            {watcherNotice}
          </p>
        )}
        <p className="text-sm font-medium text-ink dark:text-ink-dark">
          {lifecycle.headline}
        </p>
        <p
          className="mt-1 text-sm text-dim dark:text-dim-dark"
          role={merged ? "alert" : "status"}
        >
          {lifecycle.description}
        </p>
        {friendbotAccountUrl(publicKey) && (
          <ExternalLink
            className="mt-3 inline-block text-sm font-medium text-blush-500 hover:text-blush-600"
            href={friendbotAccountUrl(publicKey)!}
          >
            Fund this account with Friendbot →
          </ExternalLink>
        )}
        <p className="mt-2 text-sm text-dim dark:text-dim-dark">{lifecycle.action}</p>
        {lifecycle.minimumStartingBalance && (
          <p className="mt-2 text-xs text-dim dark:text-dim-dark">
            Minimum starting balance: {lifecycle.minimumStartingBalance} XLM (2 ×{" "}
            {lifecycle.baseReserve} XLM base reserve
            {lifecycle.estimatedReserve ? ", estimated" : ""}).
          </p>
        )}
        <p className="mt-3 break-all font-mono text-xs text-ink dark:text-ink-dark">
          {publicKey}
        </p>
        <p className="mt-1 text-xs text-dim dark:text-dim-dark">
          This public address is safe to share; the QR code for it is on the Receive
          screen. Never share your secret key or seed phrase.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-4">
          <button
            type="button"
            disabled={busy || status === "loading"}
            onClick={() => void refresh()}
            className="inline-flex min-h-[var(--nyx-control-min-height)] items-center text-sm font-medium text-blush-700 underline underline-offset-2 hover:text-blush-600 disabled:opacity-50"
          >
            Refresh
          </button>
          {stellarConfig.friendbotUrl && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void fund()}
              className="inline-flex min-h-[var(--nyx-control-min-height)] items-center text-sm font-medium text-blush-700 underline underline-offset-2 hover:text-blush-600 disabled:opacity-50"
            >
              {funding === "requesting"
                ? "Asking Friendbot…"
                : funding === "confirming"
                  ? "Waiting for your balance…"
                  : funding === "failed"
                    ? "Try Friendbot again"
                    : merged
                      ? "Fund this address again with Friendbot"
                      : "Fund this account with Friendbot"}
            </button>
          )}
        </div>
        {stellarConfig.friendbotUrl && (
          <p className="mt-2 text-xs text-dim dark:text-dim-dark">
            Friendbot is testnet-only play money with no real value. It never appears on
            mainnet.
            {merged
              ? " Only fund again after refreshing — if the account was merged, this creates a fresh account without the old trustlines."
              : ""}
          </p>
        )}
        {message && (
          <p className="mt-2 text-sm text-dim dark:text-dim-dark" role="status">
            {message}
          </p>
        )}
      </Card>
    );
  }

  const breakdown = reserve?.breakdown;
  const { visible, hiddenCount } = applyHideZero(
    orderBalances(balances, prefs.pinned),
    prefs
  );
  return (
    <>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <CardTitle>Balance</CardTitle>
          {watcherNotice && (
            <p className="mb-2 text-xs text-dim dark:text-dim-dark" role="status">
              {watcherNotice}
            </p>
          )}
          {status === "loading" && balances.length > 0 && (
            <span
              role="status"
              aria-live="polite"
              className="text-xs text-dim dark:text-dim-dark"
            >
              Refreshing…
            </span>
          )}
        </div>
        {showStale && (
          <div
            role={status === "error" ? "alert" : "status"}
            aria-live="polite"
            className="mb-3 rounded-xl border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger"
          >
            <p>
              {status === "error"
                ? balances.length > 0
                  ? `Could not refresh balances${error ? `: ${error}` : ""}. ${staleLabel}`
                  : `Could not load balances${error ? `: ${error}` : ""}.`
                : `You are offline or Stellar is unreachable. ${staleLabel}`}
            </p>
            <div className="mt-2">
              <Button variant="secondary" onClick={retry} disabled={status === "loading"}>
                Retry
              </Button>
            </div>
          </div>
        )}
        {!showStale && snapshot.state === "degraded" && snapshot.reason === "slow" && (
          <p role="status" aria-live="polite" className="mb-3 text-sm text-dim">
            Your connection to Stellar is slow. Balances may take longer to refresh.
          </p>
        )}
        {(lifecycle.state === "funded-below-reserve" || lifecycle.exactlyAtReserve) &&
          status !== "error" && (
            <div
              className="mb-3 rounded-xl border border-blush-200 bg-blush-50 dark:border-blush-800 dark:bg-blush-900 px-3 py-2"
              role={lifecycle.state === "funded-below-reserve" ? "alert" : "status"}
            >
              <p className="text-sm font-medium text-ink dark:text-ink-dark">
                {lifecycle.headline}
              </p>
              <p className="mt-1 text-sm text-dim dark:text-dim-dark">
                {lifecycle.description}
              </p>
              <p className="mt-1 text-sm text-dim dark:text-dim-dark">
                {lifecycle.action}
              </p>
            </div>
          )}
      {status === "loading" && balances.length === 0 ? (
        <p className="text-sm text-dim dark:text-dim-dark" role="status">
          Loading balances…
        </p>
      ) : balances.length === 0 && status !== "error" ? (
        <p className="text-sm text-dim dark:text-dim-dark">No assets yet.</p>
      ) : (
        <>
          <HideZeroToggle
            hideZero={prefs.hideZero}
            hiddenCount={hiddenCount}
            onChange={setHideZero}
          />
          <ul className="divide-y divide-blush-200 dark:divide-blush-800">
            {visible.map((b) => {
              const isXlm = b.assetCode === "native";
              const available = b.available ?? b.total;
              const availablePositive = compareAmounts(available, "0") > 0;
              const assetBreakdown = breakdown?.assets.find(
                (a) =>
                  a.assetCode === b.assetCode &&
                  (a.assetIssuer ?? undefined) === b.assetIssuer
              );
              return (
                <li key={`${b.assetCode}-${b.assetIssuer ?? "xlm"}`} className="py-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-ink dark:text-ink-dark">
                        {isXlm ? "XLM" : b.assetCode}
                      </span>
                      {!isXlm && (
                        <Badge tone="neutral">{b.assetIssuer?.slice(0, 8)}…</Badge>
                      )}
                      <PinToggle
                        code={isXlm ? "XLM" : b.assetCode}
                        issuer={isXlm ? undefined : b.assetIssuer}
                        pinned={prefs.pinned.includes(assetKeyOf(b))}
                        onToggle={() => togglePin(assetKeyOf(b))}
                      />
                    </div>
                    <div className="min-w-0 text-right">
                      <p
                        className={`text-sm font-medium ${availablePositive ? "text-ink dark:text-ink-dark" : "text-dim dark:text-dim-dark"}`}
                      >
                        {available} {isXlm ? "XLM" : b.assetCode} available
                      </p>
                      <p className="text-xs text-dim dark:text-dim-dark">of {b.total} total</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedAsset(b)}
                      className="inline-flex min-h-[var(--nyx-control-min-height)] items-center text-xs font-medium text-blush-600 hover:text-blush-700"
                      aria-label={`View ${isXlm ? "XLM" : b.assetCode} asset details`}
                    >
                      Details
                    </button>
                  </div>
                  {!isXlm && (
                    <AssetMetadataDetails
                      code={b.assetCode}
                      metadata={
                        b.assetIssuer
                          ? assetMetadata.get(assetMetadataKey(b.assetCode, b.assetIssuer))
                          : undefined
                      }
                    />
                  )}
                  {assetBreakdown && (
                    <details className="mt-1">
                      <summary className="cursor-pointer py-1 text-xs font-medium text-blush-700 underline underline-offset-2">
                        Why isn&apos;t it all available?
                      </summary>
                      <dl className="mt-2 space-y-1 text-xs text-dim dark:text-dim-dark">
                        <div className="flex justify-between">
                          <dt>Total</dt>
                          <dd>{assetBreakdown.total}</dd>
                        </div>
                        {isXlm && breakdown && (
                          <>
                            <div className="flex justify-between">
                              <dt>
                                Account reserve (2 × {breakdown.baseReserve} XLM
                                {breakdown.estimated ? ", estimated" : ""})
                              </dt>
                              <dd>−{stroopsToAmount(breakdown.accountComponentStroops)}</dd>
                            </div>
                            <div className="flex justify-between">
                              <dt>
                                Sub-entry reserves ({breakdown.subentryCount}:{" "}
                                {breakdown.composition.trustlines} trustlines
                                {breakdown.composition.poolShareTrustlines > 0
                                  ? `, ${breakdown.composition.poolShareTrustlines} pool-share`
                                  : ""}
                                {breakdown.composition.offers !== null
                                  ? `, ${breakdown.composition.offers} offers`
                                  : ""}
                                {breakdown.composition.extraSigners > 0
                                  ? `, ${breakdown.composition.extraSigners} extra signers`
                                  : ""}
                                {breakdown.composition.dataEntries > 0
                                  ? `, ${breakdown.composition.dataEntries} data entries`
                                  : ""}
                                )
                              </dt>
                              <dd>
                                −{stroopsToAmount(breakdown.subentryComponentStroops)}
                              </dd>
                            </div>
                            {breakdown.hasSponsorship && (
                              <div className="flex justify-between">
                                <dt>
                                  Sponsorship ({breakdown.numSponsoring} sponsoring,{" "}
                                  {breakdown.numSponsored} sponsored)
                                </dt>
                                <dd>included above</dd>
                              </div>
                            )}
                          </>
                        )}
                        <div className="flex justify-between">
                          <dt>Committed to open offers (selling liabilities)</dt>
                          <dd>−{assetBreakdown.sellingLiabilities}</dd>
                        </div>
                        <div className="flex justify-between font-medium text-ink dark:text-ink-dark">
                          <dt>Available to send</dt>
                          <dd>{assetBreakdown.available}</dd>
                        </div>
                        {assetBreakdown.shortfallStroops > 0n && (
                          <p className="text-danger dark:text-danger-dark" role="alert">
                            Reserves and offer commitments exceed this balance by{" "}
                            {assetBreakdown.shortfall}, so nothing is available to send
                            until offers are cancelled or the account is funded.
                          </p>
                        )}
                        {isXlm && breakdown?.estimated && (
                          <p>
                            Estimated: the live base reserve could not be read from Horizon,
                            so {breakdown.baseReserve} XLM per entry is assumed.
                          </p>
                        )}
                      </dl>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {reserve && (
        <p className="mt-3 text-xs text-dim dark:text-dim-dark">
          Minimum balance: {reserve.totalReserved} XLM ({reserve.baseReserveXlm} account +{" "}
          {reserve.perEntryReserveXlm} XLM per sub-entry × {reserve.subentryCount}
          {reserve.estimated ? ", estimated" : ""}). Reserved XLM can&apos;t be sent but
          is returned when you remove trustlines or offers.
        </p>
      )}
      <ContractAssetsSection publicKey={publicKey} />
      {selectedAsset && (
        <AssetDetail
          assetCode={
            selectedAsset.assetCode === "native" ? "XLM" : selectedAsset.assetCode
          }
          assetIssuer={selectedAsset.assetIssuer}
          balance={selectedAsset.total}
          limit={selectedAsset.limit}
          onClose={() => setSelectedAsset(null)}
        />
      )}
    </Card>
      <LiquidityPoolPositions
        result={poolPositions.result}
        directBalances={balances}
        loading={poolPositions.loading}
      />
      {balances.length > 0 && (
        <Card>
          <div className="flex items-center justify-between">
            <CardTitle>Indicative value</CardTitle>
            {valuationEnabled && valuationView?.stale && (
              <Badge tone="danger">Stale</Badge>
            )}
          </div>
          {!valuationEnabled ? (
            <p className="text-sm text-dim">
              Valuation is testnet-only for now; mainnet pricing has not been reviewed.
            </p>
          ) : (
            <>
              <p className="text-xs text-dim">
                Testnet DEX prices only — thin markets can be manipulated. Indicative, not
                financial advice.
              </p>
              {valuationView?.snapshot ? (
                <p className="mt-2 text-xs text-dim" role="status">
                  Source: {valuationView.snapshot.source} · as of{" "}
                  {new Date(valuationView.snapshot.fetchedAt).toLocaleString()}
                  {valuationView.stale ? " · stale" : ""}
                </p>
              ) : valuationView?.error ? (
                <p className="mt-2 text-xs text-danger" role="status">
                  Prices unavailable: {valuationView.error}
                </p>
              ) : (
                <p className="mt-2 text-xs text-dim" role="status">
                  Loading prices…
                </p>
              )}
              <ul className="mt-3 divide-y divide-blush-200">
                {portfolio.rows.map((row) => (
                  <li
                    key={row.key}
                    className="flex items-center justify-between py-2 text-sm"
                  >
                    <span className="text-ink">
                      {row.assetCode === "native" ? "XLM" : row.assetCode}
                    </span>
                    {row.valueAtomic !== null ? (
                      <span className="font-medium text-ink">
                        {formatDisplayValue(row.valueAtomic, {
                          currency: valuationCurrency,
                          precision: valuationPrecision,
                        })}
                      </span>
                    ) : (
                      <Badge tone="neutral">Unpriced</Badge>
                    )}
                  </li>
                ))}
              </ul>
              <div className="mt-3 flex items-center justify-between border-t border-blush-200 pt-3 text-sm">
                <span className="text-ink">
                  {portfolio.partial ? "Partial total" : "Total"}
                </span>
                <span className="font-semibold text-ink">
                  {portfolio.totalAvailable
                    ? formatDisplayValue(portfolio.totalAtomic, {
                        currency: valuationCurrency,
                        precision: valuationPrecision,
                      })
                    : "—"}
                </span>
              </div>
              {portfolio.partial && (
                <p className="mt-2 text-xs text-dim" role="status">
                  Excluded (no trustworthy price):{" "}
                  {portfolio.rows
                    .filter((row) => row.valueAtomic === null)
                    .map((row) => (row.assetCode === "native" ? "XLM" : row.assetCode))
                    .join(", ")}
                  . Total is partial.
                </p>
              )}
            </>
          )}
        </Card>
      )}
    </>
  );
}
