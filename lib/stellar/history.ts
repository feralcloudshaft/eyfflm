// free signals: https://194-242-56-10.sslip.io/m/gh
import { horizon, withTimeout } from "./client";
import type { HistoryEntry } from "./payments";
import { describeHorizonReadError, horizonStatus, withReadRetry } from "./retry";

/**
 * Cursor-paginated, operation-level account history fetching, decoding,
 * de-duplication, and refresh reconciliation.
 *
 * Read-only by design: this module never touches key material, signing,
 * session state, or transaction building.
 */

/** Default number of operations requested per Horizon page. */
export const HISTORY_PAGE_SIZE = 20;

export type HistoryDirection = "sent" | "received" | "self" | "other";

export type HistoryMemoType = "none" | "text" | "id" | "hash" | "return";

export type KnownHistoryOperationType =
  | "payment"
  | "create_account"
  | "change_trust"
  | "account_merge"
  | "path_payment_strict_receive"
  | "path_payment_strict_send";

/**
 * Extended operation-level history entry. Backward-compatible with
 * {@link HistoryEntry} so existing receipt, grouping, and failure helpers
 * continue working seamlessly.
 */
export interface HistoryOperationEntry extends Omit<HistoryEntry, "direction"> {
  direction: HistoryDirection;
  /** Horizon operation type (e.g. "payment", "create_account", "change_trust", or future types). */
  operationType: string;
  /** Horizon paging token used for deterministic ordering and cursor pagination. */
  pagingToken?: string;
  /** Memo type reported on the parent transaction ("none" when omitted). */
  memoType?: HistoryMemoType;
  /** Ledger sequence number where the transaction closed. */
  ledger?: number;
  /** Operation source account (may differ from counterparty or active account). */
  sourceAccount?: string;
  /** True when the active account is neither the source nor destination (e.g. fee payer only). */
  isFeePayerOnly?: boolean;
  /** Trustline limit for `change_trust` operations ("0.0000000" means trustline removal). */
  trustlineLimit?: string;
  /** Source amount spent in path payments. */
  sourceAmount?: string;
  /** Source asset code in path payments ("native" for XLM). */
  sourceAssetCode?: string;
  /** Source asset issuer in path payments. */
  sourceAssetIssuer?: string;
  /** Starting balance / funder account for `create_account`, or destination for `account_merge`. */
  funder?: string;
  /** Account created by `create_account` or merged in `account_merge`. */
  targetAccount?: string;
}

export interface HistoryPageResult {
  entries: HistoryOperationEntry[];
  /** Cursor for the next (older) page, or null when the end of history is reached. */
  nextCursor: string | null;
  /** True when Horizon returned 404 (account does not exist / unfunded yet). */
  accountNotFound?: boolean;
}

/** Raw Horizon operation record subset decoded by Nyx. */
export interface RawOperationRecord {
  id: string;
  paging_token?: string;
  type: string;
  type_contains?: string;
  transaction_hash: string;
  transaction_successful?: boolean;
  created_at: string;
  source_account?: string;
  // payment / path_payment
  from?: string;
  to?: string;
  asset_type?: string;
  asset_code?: string;
  asset_issuer?: string;
  amount?: string;
  source_amount?: string;
  source_asset_type?: string;
  source_asset_code?: string;
  source_asset_issuer?: string;
  // create_account
  funder?: string;
  account?: string;
  starting_balance?: string;
  // change_trust
  trustor?: string;
  trustee?: string;
  limit?: string;
  // account_merge
  into?: string;
}

/** Transaction-level metadata attached to operations via best-effort lookup. */
export interface TransactionMeta {
  memo?: string;
  memoType: HistoryMemoType;
  resultCode?: string;
  feeCharged?: string;
  ledger?: number;
  feeAccount?: string;
}

function normalizeMemoType(raw: unknown): HistoryMemoType {
  if (raw === "text" || raw === "id" || raw === "hash" || raw === "return") {
    return raw;
  }
  return "none";
}

function normalizeAssetCode(assetType?: string, assetCode?: string): string {
  if (!assetType || assetType === "native") return "native";
  return assetCode ?? "?";
}

/**
 * Decode a single raw Horizon operation record into a display-safe
 * {@link HistoryOperationEntry}. Unknown or future operation types never
 * throw; they decode to a safe generic summary.
 */
export function decodeOperationRecord(
  raw: RawOperationRecord,
  activeAccount: string,
  txMeta?: TransactionMeta
): HistoryOperationEntry {
  const opType = typeof raw.type === "string" && raw.type.trim() ? raw.type : "unknown";
  const successful = raw.transaction_successful !== false;
  const sourceAccount = raw.source_account ?? txMeta?.feeAccount;

  const base = {
    id: String(raw.id),
    hash: String(raw.transaction_hash ?? ""),
    pagingToken: typeof raw.paging_token === "string" ? raw.paging_token : undefined,
    operationType: opType,
    createdAt: raw.created_at ?? "",
    memo: txMeta?.memo,
    memoType: txMeta?.memoType ?? (txMeta?.memo ? "text" : "none"),
    successful,
    resultCode: txMeta?.resultCode,
    feeCharged: txMeta?.feeCharged,
    ledger: txMeta?.ledger,
    sourceAccount,
  };

  if (
    opType === "payment" ||
    opType === "path_payment_strict_receive" ||
    opType === "path_payment_strict_send"
  ) {
    const from = raw.from ?? sourceAccount ?? "";
    const to = raw.to ?? "";
    const isFrom = from === activeAccount;
    const isTo = to === activeAccount;
    const direction: HistoryDirection =
      isFrom && isTo ? "self" : isFrom ? "sent" : isTo ? "received" : "other";
    const counterparty = isFrom ? to : isTo ? from : to || from;
    const isFeePayerOnly = !isFrom && !isTo;

    return {
      ...base,
      direction,
      assetCode: normalizeAssetCode(raw.asset_type, raw.asset_code),
      assetIssuer: raw.asset_type === "native" ? undefined : raw.asset_issuer,
      amount: raw.amount ?? "0",
      counterparty,
      isFeePayerOnly,
      ...(opType !== "payment"
        ? {
            sourceAmount: raw.source_amount,
            sourceAssetCode: normalizeAssetCode(
              raw.source_asset_type,
              raw.source_asset_code
            ),
            sourceAssetIssuer:
              raw.source_asset_type === "native" ? undefined : raw.source_asset_issuer,
          }
        : {}),
    };
  }

  if (opType === "create_account") {
    const funder = raw.funder ?? sourceAccount ?? "";
    const created = raw.account ?? "";
    const isFunder = funder === activeAccount;
    const isCreated = created === activeAccount;
    const direction: HistoryDirection =
      isFunder && isCreated
        ? "self"
        : isFunder
          ? "sent"
          : isCreated
            ? "received"
            : "other";
    const counterparty = isFunder ? created : isCreated ? funder : created || funder;

    return {
      ...base,
      direction,
      assetCode: "native",
      amount: raw.starting_balance ?? "0",
      counterparty,
      funder,
      targetAccount: created,
      isFeePayerOnly: !isFunder && !isCreated,
    };
  }

  if (opType === "change_trust") {
    const trustor = raw.trustor ?? sourceAccount ?? "";
    const issuer = raw.asset_issuer ?? raw.trustee ?? "";
    const isTrustor = trustor === activeAccount;
    const isIssuer = issuer === activeAccount;

    return {
      ...base,
      direction: "other",
      assetCode: normalizeAssetCode(raw.asset_type, raw.asset_code),
      assetIssuer: raw.asset_type === "native" ? undefined : issuer || undefined,
      amount: raw.limit ?? "0",
      trustlineLimit: raw.limit ?? "0",
      counterparty: isTrustor ? issuer : trustor,
      isFeePayerOnly: !isTrustor && !isIssuer,
    };
  }

  if (opType === "account_merge") {
    const merged = raw.account ?? sourceAccount ?? "";
    const into = raw.into ?? "";
    const isMerged = merged === activeAccount;
    const isInto = into === activeAccount;
    const direction: HistoryDirection =
      isMerged && isInto ? "self" : isMerged ? "sent" : isInto ? "received" : "other";
    const counterparty = isMerged ? into : isInto ? merged : into || merged;

    return {
      ...base,
      direction,
      assetCode: "native",
      amount: "0",
      counterparty,
      targetAccount: merged,
      isFeePayerOnly: !isMerged && !isInto,
    };
  }

  // Unknown or future operation type: safe generic summary, never crash.
  const isSource = sourceAccount === activeAccount;
  return {
    ...base,
    direction: "other",
    assetCode: normalizeAssetCode(raw.asset_type, raw.asset_code),
    assetIssuer: raw.asset_type === "native" ? undefined : raw.asset_issuer,
    amount: raw.amount ?? "0",
    counterparty: raw.to ?? raw.account ?? sourceAccount ?? "",
    isFeePayerOnly: !isSource,
  };
}

/**
 * Parse a numeric paging token or operation ID as BigInt for exact descending
 * ordering (Horizon tokens exceed Number.MAX_SAFE_INTEGER).
 */
function parseBigIntToken(value?: string): bigint | null {
  if (!value || !/^\d+$/.test(value)) return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

/**
 * Compare two history entries in strict descending order (newest first).
 * Prefers Horizon paging tokens / numeric IDs so same-second transactions
 * retain deterministic ledger order.
 */
export function compareHistoryDesc(
  a: Pick<HistoryOperationEntry, "id" | "pagingToken" | "createdAt">,
  b: Pick<HistoryOperationEntry, "id" | "pagingToken" | "createdAt">
): number {
  const tokenA = parseBigIntToken(a.pagingToken) ?? parseBigIntToken(a.id);
  const tokenB = parseBigIntToken(b.pagingToken) ?? parseBigIntToken(b.id);
  if (tokenA !== null && tokenB !== null && tokenA !== tokenB) {
    return tokenA > tokenB ? -1 : 1;
  }

  const timeA = Date.parse(a.createdAt);
  const timeB = Date.parse(b.createdAt);
  if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
    return timeB - timeA;
  }

  if (a.id === b.id) return 0;
  return a.id > b.id ? -1 : 1;
}

/**
 * De-duplicate history entries by `id` and return them in strict descending
 * order. When the same ID appears twice, the newer/incoming entry wins so
 * refreshed metadata (e.g. memo/fee enrichment) updates cleanly.
 */
export function deduplicateHistoryEntries<
  T extends Pick<HistoryOperationEntry, "id" | "pagingToken" | "createdAt">,
>(entries: readonly T[]): T[] {
  const byId = new Map<string, T>();
  for (const entry of entries) {
    byId.set(entry.id, entry);
  }
  return Array.from(byId.values()).sort(compareHistoryDesc);
}

/**
 * Append a newly fetched older page to already-loaded entries, removing
 * duplicate IDs from overlapping cursors and preserving descending order.
 */
export function appendHistoryPage<
  T extends Pick<HistoryOperationEntry, "id" | "pagingToken" | "createdAt">,
>(existing: readonly T[], incoming: readonly T[]): T[] {
  return deduplicateHistoryEntries([...existing, ...incoming]);
}

/**
 * Reconcile a refreshed first page (`freshHead`) against `existing` loaded
 * pages. Newly arrived items are prepended once, overlapping IDs are updated
 * in place without duplication, and previously loaded older pages are kept.
 */
export function reconcileHistoryRefresh<
  T extends Pick<HistoryOperationEntry, "id" | "pagingToken" | "createdAt">,
>(
  existing: readonly T[],
  freshHead: readonly T[]
): {
  entries: T[];
  addedCount: number;
} {
  const existingIds = new Set(existing.map((e) => e.id));
  let addedCount = 0;
  for (const item of freshHead) {
    if (!existingIds.has(item.id)) addedCount += 1;
  }
  const merged = deduplicateHistoryEntries([...existing, ...freshHead]);
  return { entries: merged, addedCount };
}

/**
 * Extract the next cursor for descending pagination.
 * Returns `null` when Horizon indicates no further records (short/empty page
 * or repeated cursor that would stall pagination).
 */
export function extractNextCursor(
  records: readonly { paging_token?: string }[],
  nextHref: string | undefined,
  pageSize: number = HISTORY_PAGE_SIZE,
  previousCursor?: string
): string | null {
  if (records.length === 0) return null;

  let candidate: string | null = null;
  const cursorMatch = nextHref?.match(/[?&]cursor=([^&]+)/);
  if (cursorMatch) {
    candidate = decodeURIComponent(cursorMatch[1]);
  } else if (records.length >= pageSize) {
    const lastToken = records[records.length - 1]?.paging_token;
    if (typeof lastToken === "string" && lastToken.length > 0) {
      candidate = lastToken;
    }
  }

  if (!candidate) return null;
  if (previousCursor && candidate === previousCursor) return null;
  return candidate;
}

/**
 * Fetch one cursor-paginated page of operations for `address` in descending
 * order, enriching unique transaction hashes with memo, fee, ledger, and
 * result code metadata (best effort).
 */
export async function fetchAccountHistoryPage(
  address: string,
  cursor?: string,
  options: { limit?: number } = {}
): Promise<HistoryPageResult> {
  const limit = options.limit ?? HISTORY_PAGE_SIZE;
  let call = horizon.operations().forAccount(address).limit(limit).order("desc");
  if (cursor) call = call.cursor(cursor);

  let page: {
    records: unknown[];
    _links?: { next?: { href?: string } };
  };
  try {
    page = (await withReadRetry(() => withTimeout(call.call()))) as unknown as {
      records: unknown[];
      _links?: { next?: { href?: string } };
    };
  } catch (error) {
    if (horizonStatus(error) === 404) {
      return { entries: [], nextCursor: null, accountNotFound: true };
    }
    throw new Error(describeHorizonReadError(error));
  }

  const rawRecords = Array.isArray(page.records)
    ? (page.records as RawOperationRecord[])
    : [];

  // Enrich unique parent transactions in parallel (best effort so a single
  // transaction lookup failure never blanks the page).
  const hashes = [
    ...new Set(
      rawRecords
        .map((r) => r.transaction_hash)
        .filter((h): h is string => typeof h === "string" && h.length > 0)
    ),
  ];

  const metaByHash = new Map<string, TransactionMeta>();
  await Promise.all(
    hashes.map(async (hash) => {
      try {
        const txRecord = (await withTimeout(
          horizon.transactions().transaction(hash).call()
        )) as unknown as {
          memo?: unknown;
          memo_type?: unknown;
          fee_charged?: unknown;
          ledger_attr?: unknown;
          ledger?: unknown;
          fee_account?: unknown;
          result_codes?: { transaction?: unknown };
          result_code?: unknown;
        };

        const memoType = normalizeMemoType(txRecord.memo_type);
        const rawMemo =
          typeof txRecord.memo === "string" && txRecord.memo !== "none"
            ? txRecord.memo
            : undefined;
        const resultCode = txRecord.result_codes?.transaction ?? txRecord.result_code;
        const ledgerRaw = txRecord.ledger_attr ?? txRecord.ledger;

        metaByHash.set(hash, {
          memo: memoType === "none" ? undefined : rawMemo,
          memoType: rawMemo ? (memoType === "none" ? "text" : memoType) : memoType,
          resultCode: typeof resultCode === "string" ? resultCode : undefined,
          feeCharged:
            typeof txRecord.fee_charged === "string" ? txRecord.fee_charged : undefined,
          ledger: typeof ledgerRaw === "number" ? ledgerRaw : undefined,
          feeAccount:
            typeof txRecord.fee_account === "string" ? txRecord.fee_account : undefined,
        });
      } catch {
        // Best-effort enrichment only.
      }
    })
  );

  const decoded = rawRecords.map((raw) =>
    decodeOperationRecord(raw, address, metaByHash.get(raw.transaction_hash))
  );

  const nextCursor = extractNextCursor(
    rawRecords,
    page._links?.next?.href,
    limit,
    cursor
  );

  return {
    entries: deduplicateHistoryEntries(decoded),
    nextCursor,
  };
}
