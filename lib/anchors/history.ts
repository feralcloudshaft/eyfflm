// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
import { horizon, withTimeout } from "../stellar/client";
import type { HistoryOperationEntry } from "../stellar/history";
import { withReadRetry } from "../stellar/retry";
import type { AnchorDirection, PendingAnchorRecord } from "./sep24";
import {
  anchorStatusKey,
  describeAnchorStatus,
  type AnchorProtocol,
  type AnchorStatusInfo,
  type TrackedAnchorStatus,
} from "./status";

/**
 * Anchor rows for history (issue #58): the `statusSource: "anchor"`
 * adapter.
 *
 * On-chain history rows come from Horizon and prove value moved.
 * Anchor rows come from the anchor's own status report and prove no
 * such thing, so they are a separate type — deliberately NOT an
 * extension of `HistoryEntry` in `lib/stellar/payments.ts` — labelled
 * `statusSource: "anchor"` and rendered distinctly.
 *
 * The honesty rules enforced here:
 * - An explorer link exists only when the anchor supplied an on-chain
 *   hash AND Horizon confirms that transaction exists and succeeded
 *   ({@link confirmAnchorTransactionOnHorizon}, or the hash appearing
 *   in already-loaded Horizon history). Anchor status alone — even
 *   `completed` — never produces a link or an on-chain "complete".
 * - `completed` with no `stellar_transaction_id` says exactly that:
 *   the anchor reports completion but Nyx cannot confirm settlement.
 * - Amounts are shown as anchor-reported (amount out for deposits,
 *   amount in for withdrawals), never invented: a missing amount stays
 *   missing instead of becoming zero.
 * - Anchor rows never enter the monthly summary totals; only Horizon
 *   rows do (see `components/HistoryList.tsx`).
 */

export interface AnchorHistoryEntry {
  /** `anchor:{anchorId}:{transactionId}` — cannot collide with Horizon ids. */
  id: string;
  statusSource: "anchor";
  anchorId: string;
  anchorName: string;
  transactionId: string;
  protocol: AnchorProtocol;
  direction: AnchorDirection;
  assetCode: string;
  assetIssuer?: string;
  /** Anchor-reported display amount (decimal string), when known. */
  amount?: string;
  amountIn?: string;
  amountOut?: string;
  amountFee?: string;
  status: AnchorStatusInfo;
  /** Session start (anchor `started_at`, else local record creation). */
  createdAt: string;
  updatedAt?: string;
  /** Hash the anchor claims; unconfirmed until Horizon says otherwise. */
  stellarTransactionId?: string;
  /** True only when Horizon confirms the claimed hash succeeded. */
  horizonConfirmed: boolean;
  /** Hash safe to link to an explorer, or null. See honesty rules above. */
  explorerHash: string | null;
  /** True only with a Horizon-confirmed hash; never from status alone. */
  completeOnChain: boolean;
  /** Latest poll failure (safe text); last known status is still shown. */
  lastError?: string;
  statusRegressed: boolean;
  previousRawStatus?: string;
  headline: string;
  /** Status label + confirmation state, e.g. for the row subline. */
  subline: string;
  /** One honest sentence about confirmation, for detail/aria text. */
  confirmationNote: string;
}

export function isAnchorHistoryEntry(value: unknown): value is AnchorHistoryEntry {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { statusSource?: unknown }).statusSource === "anchor"
  );
}

const TX_HASH = /^[0-9a-fA-F]{64}$/;

function confirmationNote(entry: {
  status: AnchorStatusInfo;
  stellarTransactionId?: string;
  horizonConfirmed: boolean;
}): string {
  if (entry.horizonConfirmed && entry.stellarTransactionId) {
    return "Confirmed on-chain: Horizon has this transaction. The status above is still the anchor's report.";
  }
  if (entry.stellarTransactionId) {
    return "The anchor gave an on-chain transaction id that Nyx has not confirmed on Horizon yet, so there is no explorer link until it checks out.";
  }
  if (entry.status.status === "completed") {
    return "The anchor reports completed but gave no on-chain transaction id, so Nyx cannot confirm settlement on Horizon. Check your balance and ask the anchor if funds are missing.";
  }
  return "Reported by the anchor, not confirmed on-chain. Nyx will only call this settled once Horizon confirms it.";
}

/**
 * Adapt one pending record and/or tracked status into a history row.
 * Either source may be missing (record without a poll yet, restored
 * status whose record was dismissed); both missing returns null.
 * `horizonConfirmed` must come from Horizon, never from the anchor.
 */
export function toAnchorHistoryEntry(input: {
  record?: PendingAnchorRecord;
  tracked?: TrackedAnchorStatus;
  horizonConfirmed?: boolean;
}): AnchorHistoryEntry | null {
  const { record, tracked } = input;
  if (!record && !tracked) return null;
  const anchorId = tracked?.anchorId ?? record!.anchorId;
  const transactionId = tracked?.transactionId ?? record!.id;
  const direction: AnchorDirection =
    tracked?.direction ?? tracked?.snapshot?.direction ?? record!.direction;
  const assetCode = tracked?.assetCode ?? record!.assetCode;
  const snapshot = tracked?.snapshot ?? null;
  const status =
    tracked?.status ??
    (record?.status ? describeAnchorStatus(record.status) : null) ??
    describeAnchorStatus(undefined);
  const stellarTransactionId =
    snapshot?.stellarTransactionId && TX_HASH.test(snapshot.stellarTransactionId)
      ? snapshot.stellarTransactionId.toLowerCase()
      : undefined;
  const horizonConfirmed =
    input.horizonConfirmed === true && stellarTransactionId !== undefined;
  const amountIn = snapshot?.amountIn;
  const amountOut = snapshot?.amountOut;
  const amount =
    direction === "deposit"
      ? (amountOut ?? amountIn ?? record?.amount ?? undefined)
      : (amountIn ?? amountOut ?? record?.amount ?? undefined);
  const anchorName = tracked?.anchorName ?? record!.anchorName;
  const createdAt = snapshot?.startedAt ?? record?.createdAt ?? tracked?.createdAt ?? "";
  const note = confirmationNote({ status, stellarTransactionId, horizonConfirmed });
  const headline = amount
    ? `Anchor ${direction} · ${amount} ${assetCode}`
    : `Anchor ${direction} · ${assetCode}`;
  return {
    id: `anchor:${anchorStatusKey(anchorId, transactionId)}`,
    statusSource: "anchor",
    anchorId,
    anchorName,
    transactionId,
    protocol: tracked?.protocol ?? "sep24",
    direction,
    assetCode,
    assetIssuer: tracked?.assetIssuer ?? record?.assetIssuer,
    amount: amount ?? undefined,
    amountIn,
    amountOut,
    amountFee: snapshot?.amountFee,
    status,
    createdAt,
    updatedAt: tracked?.updatedAt,
    stellarTransactionId,
    horizonConfirmed,
    explorerHash: horizonConfirmed ? stellarTransactionId : null,
    completeOnChain: horizonConfirmed,
    lastError: tracked?.lastError,
    statusRegressed: tracked?.statusRegressed ?? false,
    previousRawStatus: tracked?.previousRawStatus,
    headline,
    subline: `${anchorName} · ${status.label} · anchor-reported`,
    confirmationNote: note,
  };
}

/**
 * Build deduplicated anchor rows (newest first) from local records and
 * tracked statuses. `confirmedHashes` are hashes Horizon has already
 * confirmed (loaded history rows and/or
 * {@link confirmAnchorTransactionOnHorizon} results), lowercased.
 */
export function buildAnchorHistoryEntries(input: {
  records?: readonly PendingAnchorRecord[];
  tracked?: readonly TrackedAnchorStatus[];
  confirmedHashes?: ReadonlySet<string>;
}): AnchorHistoryEntry[] {
  const byKey = new Map<
    string,
    { record?: PendingAnchorRecord; tracked?: TrackedAnchorStatus }
  >();
  for (const record of input.records ?? []) {
    const key = anchorStatusKey(record.anchorId, record.id);
    byKey.set(key, { ...byKey.get(key), record });
  }
  for (const tracked of input.tracked ?? []) {
    byKey.set(tracked.key, { ...byKey.get(tracked.key), tracked });
  }
  const entries: AnchorHistoryEntry[] = [];
  for (const pair of byKey.values()) {
    const hash = pair.tracked?.snapshot?.stellarTransactionId?.toLowerCase();
    const entry = toAnchorHistoryEntry({
      ...pair,
      horizonConfirmed: hash !== undefined && (input.confirmedHashes?.has(hash) ?? false),
    });
    if (entry) entries.push(entry);
  }
  return entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** One row of merged history: Horizon-proven or anchor-reported. */
export type HistoryRow =
  | {
      kind: "on-chain";
      statusSource: "horizon";
      id: string;
      createdAt: string;
      entry: HistoryOperationEntry;
    }
  | {
      kind: "anchor";
      statusSource: "anchor";
      id: string;
      createdAt: string;
      entry: AnchorHistoryEntry;
    };

/**
 * Merge Horizon rows with anchor rows, newest first. Both rows are
 * kept when an anchor transaction also appears on-chain: the Horizon
 * row proves the payment, the anchor row explains the process, and
 * neither impersonates the other. Ties put the Horizon row first.
 */
export function mergeHistoryRows(
  onChain: readonly HistoryOperationEntry[],
  anchor: readonly AnchorHistoryEntry[]
): HistoryRow[] {
  const rows: HistoryRow[] = [
    ...onChain.map((entry): HistoryRow => ({
      kind: "on-chain",
      statusSource: "horizon",
      id: entry.id,
      createdAt: entry.createdAt,
      entry,
    })),
    ...anchor.map((entry): HistoryRow => ({
      kind: "anchor",
      statusSource: "anchor",
      id: entry.id,
      createdAt: entry.createdAt,
      entry,
    })),
  ];
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const byTime = b.row.createdAt.localeCompare(a.row.createdAt);
      if (byTime !== 0) return byTime;
      if (a.row.kind !== b.row.kind) return a.row.kind === "on-chain" ? -1 : 1;
      return a.index - b.index;
    })
    .map(({ row }) => row);
}

/**
 * Ask Horizon whether a claimed hash exists and succeeded. This is the
 * only path that may turn an anchor-claimed hash into an explorer link
 * or an on-chain-complete row. Returns false for a malformed hash, a
 * 404 (not on this network / not yet), or a failed transaction;
 * transient Horizon errors throw so the caller can retry later instead
 * of caching a false negative.
 */
export async function confirmAnchorTransactionOnHorizon(
  hash: string,
  deps: {
    lookup?: (hash: string) => Promise<{ successful?: boolean } | null>;
  } = {}
): Promise<boolean> {
  if (!TX_HASH.test(hash)) return false;
  const normalized = hash.toLowerCase();
  const lookup =
    deps.lookup ??
    (async (h: string) => {
      try {
        const record = (await withReadRetry(() =>
          withTimeout(horizon.transactions().transaction(h).call())
        )) as unknown as { successful?: unknown };
        return { successful: record.successful === true };
      } catch (error) {
        const status = (error as { response?: { status?: unknown } })?.response?.status;
        if (status === 404) return null;
        throw error;
      }
    });
  const result = await lookup(normalized);
  return result?.successful === true;
}
