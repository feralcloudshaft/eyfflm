// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
import type { HistoryOperationEntry } from "../stellar/history";

/**
 * Pure, UI-free client-side search and filtering for loaded account history.
 *
 * Operates strictly in-browser over already-fetched public Horizon rows.
 * Never performs network requests and never touches secret material.
 */

export type HistoryFilterDirection = "all" | "received" | "sent" | "self";

export type HistoryFilterType = "all" | "payment" | "trustline" | "account";

export type OperationCategory = "payment" | "trustline" | "account" | "other";

export interface HistoryFilter {
  /** Free-text search over counterparty, asset code/issuer, memo, and tx hash. */
  query: string;
  /** Direction filter: all, incoming (received), outgoing (sent), or self. */
  direction: HistoryFilterDirection;
  /** High-level operation category filter. */
  type: HistoryFilterType;
  /** `"all"` or a specific asset key (`"native"` or `"CODE:ISSUER"` / `"CODE"`). */
  asset: string;
  /** Inclusive start date in `YYYY-MM-DD` format, or empty string. */
  dateFrom: string;
  /** Inclusive end date in `YYYY-MM-DD` format, or empty string. */
  dateTo: string;
}

export interface HistoryAssetOption {
  /** Stable filter key: `"native"` or `"CODE:ISSUER"` (or `"CODE"` when issuer absent). */
  key: string;
  /** Display label for filter dropdowns. */
  label: string;
  code: string;
  issuer?: string;
}

export const DEFAULT_HISTORY_FILTER: HistoryFilter = {
  query: "",
  direction: "all",
  type: "all",
  asset: "all",
  dateFrom: "",
  dateTo: "",
};

const PAYMENT_OPS = new Set([
  "payment",
  "path_payment_strict_receive",
  "path_payment_strict_send",
]);

const TRUSTLINE_OPS = new Set(["change_trust", "allow_trust", "set_trust_line_flags"]);

const ACCOUNT_OPS = new Set([
  "create_account",
  "account_merge",
  "set_options",
  "manage_data",
  "bump_sequence",
]);

/** Map a Horizon operation type string to a high-level filter category. */
export function classifyOperationCategory(operationType: string): OperationCategory {
  const normalized = operationType.trim().toLowerCase();
  if (PAYMENT_OPS.has(normalized)) return "payment";
  if (TRUSTLINE_OPS.has(normalized)) return "trustline";
  if (ACCOUNT_OPS.has(normalized)) return "account";
  return "other";
}

/** Build a stable asset filter key for a history entry. */
export function historyAssetKey(
  entry: Pick<HistoryOperationEntry, "assetCode" | "assetIssuer">
): string {
  if (entry.assetCode === "native") return "native";
  return entry.assetIssuer ? `${entry.assetCode}:${entry.assetIssuer}` : entry.assetCode;
}

/** Format a human-readable asset option label, disambiguating duplicate codes by issuer. */
function formatAssetOptionLabel(
  code: string,
  issuer: string | undefined,
  ambiguousCode: boolean
): string {
  if (code === "native") return "XLM (native)";
  if (ambiguousCode && issuer) {
    return `${code} (${issuer.slice(0, 4)}…${issuer.slice(-4)})`;
  }
  return code;
}

/**
 * Extract sorted unique assets present in the loaded history entries so the
 * asset filter dropdown stays accurate and never invents assets.
 */
export function getAvailableHistoryAssets(
  entries: readonly Pick<HistoryOperationEntry, "assetCode" | "assetIssuer">[]
): HistoryAssetOption[] {
  const seen = new Map<string, { code: string; issuer?: string }>();
  const codeCounts = new Map<string, number>();

  for (const entry of entries) {
    const key = historyAssetKey(entry);
    if (seen.has(key)) continue;
    seen.set(key, { code: entry.assetCode, issuer: entry.assetIssuer });
    codeCounts.set(entry.assetCode, (codeCounts.get(entry.assetCode) ?? 0) + 1);
  }

  const options: HistoryAssetOption[] = [];
  for (const [key, info] of seen.entries()) {
    const ambiguous = (codeCounts.get(info.code) ?? 0) > 1;
    options.push({
      key,
      label: formatAssetOptionLabel(info.code, info.issuer, ambiguous),
      code: info.code,
      issuer: info.issuer,
    });
  }

  return options.sort((a, b) => {
    if (a.key === "native") return -1;
    if (b.key === "native") return 1;
    return a.label.localeCompare(b.label) || a.key.localeCompare(b.key);
  });
}

/** Return true when any search or filter criterion is active. */
export function hasActiveHistoryFilters(filter: HistoryFilter): boolean {
  return (
    filter.query.trim().length > 0 ||
    filter.direction !== "all" ||
    filter.type !== "all" ||
    filter.asset !== "all" ||
    filter.dateFrom.trim().length > 0 ||
    filter.dateTo.trim().length > 0
  );
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Convert an ISO timestamp into a `YYYY-MM-DD` calendar date key in `timeZone`.
 * Returns null if `createdAt` cannot be parsed.
 */
function entryDateKey(createdAt: string, formatter: Intl.DateTimeFormat): string | null {
  const parsed = new Date(createdAt);
  if (Number.isNaN(parsed.getTime())) return null;
  const parts = formatter.formatToParts(parsed);
  let year = "";
  let month = "";
  let day = "";
  for (const part of parts) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
  }
  if (!year || !month || !day) return null;
  return `${year}-${month}-${day}`;
}

function matchesQuery(entry: HistoryOperationEntry, needle: string): boolean {
  if (entry.counterparty && entry.counterparty.toLowerCase().includes(needle)) {
    return true;
  }
  if (entry.hash && entry.hash.toLowerCase().includes(needle)) {
    return true;
  }
  if (entry.memo && entry.memo.toLowerCase().includes(needle)) {
    return true;
  }
  const displayAsset =
    entry.assetCode === "native" ? "xlm" : entry.assetCode.toLowerCase();
  if (displayAsset.includes(needle) || entry.assetCode.toLowerCase().includes(needle)) {
    return true;
  }
  if (entry.assetIssuer && entry.assetIssuer.toLowerCase().includes(needle)) {
    return true;
  }
  if (entry.sourceAssetCode) {
    const srcDisplay =
      entry.sourceAssetCode === "native" ? "xlm" : entry.sourceAssetCode.toLowerCase();
    if (
      srcDisplay.includes(needle) ||
      entry.sourceAssetCode.toLowerCase().includes(needle)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Filter loaded history entries in a single pass, combining all active criteria
 * with logical AND while preserving the input order (newest first).
 */
export function filterHistoryEntries(
  entries: readonly HistoryOperationEntry[],
  filter: HistoryFilter,
  options: { timeZone?: string } = {}
): HistoryOperationEntry[] {
  const needle = filter.query.trim().toLowerCase();
  const hasQuery = needle.length > 0;
  const hasDirection = filter.direction !== "all";
  const hasType = filter.type !== "all";
  const hasAsset = filter.asset !== "all";
  const dateFrom = ISO_DATE_RE.test(filter.dateFrom.trim()) ? filter.dateFrom.trim() : "";
  const dateTo = ISO_DATE_RE.test(filter.dateTo.trim()) ? filter.dateTo.trim() : "";
  const hasDateFilter = dateFrom.length > 0 || dateTo.length > 0;

  if (!hasQuery && !hasDirection && !hasType && !hasAsset && !hasDateFilter) {
    return entries.slice();
  }

  // Construct the date formatter once per filter pass so 500+ rows stay fast.
  const dateFormatter = hasDateFilter
    ? new Intl.DateTimeFormat("en-CA", {
        timeZone: options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      })
    : null;

  const matched: HistoryOperationEntry[] = [];
  for (const entry of entries) {
    if (hasDirection && entry.direction !== filter.direction) continue;
    if (hasType && classifyOperationCategory(entry.operationType) !== filter.type) {
      continue;
    }
    if (hasAsset && historyAssetKey(entry) !== filter.asset) continue;
    if (hasDateFilter && dateFormatter) {
      const key = entryDateKey(entry.createdAt, dateFormatter);
      if (key === null) continue;
      if (dateFrom && key < dateFrom) continue;
      if (dateTo && key > dateTo) continue;
    }
    if (hasQuery && !matchesQuery(entry, needle)) continue;
    matched.push(entry);
  }
  return matched;
}
