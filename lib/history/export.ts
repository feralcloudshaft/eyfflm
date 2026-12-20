// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
import type { HistoryOperationEntry } from "../stellar/history";

/**
 * Pure, UI-free, in-browser CSV and JSON export for loaded account history.
 *
 * Security invariants:
 * - Exports ONLY explicitly whitelisted public chain fields from loaded rows.
 * - Never accesses, reads, or emits secret keys, session state, or keystore data.
 * - Makes zero network requests.
 * - Neutralises spreadsheet formula injection (`=`, `+`, `-`, `@`, tab, CR)
 *   in CSV cells before RFC 4180 quoting.
 * - Preserves amounts as exact decimal strings (never parsed as floats).
 */

export const HISTORY_CSV_COLUMNS = [
  "id",
  "created_at",
  "operation_type",
  "direction",
  "status",
  "asset_code",
  "asset_issuer",
  "amount",
  "counterparty",
  "memo",
  "memo_type",
  "fee_stroops",
  "ledger",
  "tx_hash",
] as const;

export type HistoryExportScope = "filtered" | "all-loaded";

export interface ExportedHistoryRow {
  id: string;
  createdAt: string;
  operationType: string;
  direction: string;
  status: "success" | "failed";
  assetCode: string;
  assetIssuer: string;
  /** Exact decimal string from Horizon — never converted to JS Number. */
  amount: string;
  counterparty: string;
  memo: string;
  memoType: string;
  feeStroops: string;
  ledger: number | null;
  txHash: string;
}

export interface HistoryJsonExport {
  schemaVersion: 1;
  exportedAt: string;
  network: string;
  scope: HistoryExportScope;
  loadedCount: number;
  exportedCount: number;
  entries: ExportedHistoryRow[];
}

/**
 * Leading characters that spreadsheet applications (Excel, LibreOffice Calc,
 * Google Sheets) may interpret as formulas or DDE commands.
 */
const FORMULA_PREFIX_RE = /^[\t\r]*[=+\-@]|^[\t\r]/;

/**
 * Normalize a timestamp string to canonical ISO-8601 when parseable,
 * otherwise return the raw string untouched.
 */
function normalizeIsoTimestamp(value: string): string {
  if (!value) return "";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

/**
 * Project a {@link HistoryOperationEntry} into an explicitly whitelisted
 * export row. Unknown or extraneous properties on the input object are
 * ignored so secret or session fields can never leak into exports.
 */
export function toExportedHistoryRow(entry: HistoryOperationEntry): ExportedHistoryRow {
  return {
    id: String(entry.id ?? ""),
    createdAt: normalizeIsoTimestamp(entry.createdAt),
    operationType: String(entry.operationType ?? ""),
    direction: String(entry.direction ?? ""),
    status: entry.successful ? "success" : "failed",
    assetCode: entry.assetCode === "native" ? "XLM" : String(entry.assetCode ?? ""),
    assetIssuer: entry.assetCode === "native" ? "" : String(entry.assetIssuer ?? ""),
    amount: String(entry.amount ?? "0"),
    counterparty: String(entry.counterparty ?? ""),
    memo: entry.memo !== undefined && entry.memo !== null ? String(entry.memo) : "",
    memoType: String(entry.memoType ?? (entry.memo ? "text" : "none")),
    feeStroops: entry.feeCharged !== undefined ? String(entry.feeCharged) : "",
    ledger:
      typeof entry.ledger === "number" && Number.isFinite(entry.ledger)
        ? entry.ledger
        : null,
    txHash: String(entry.hash ?? ""),
  };
}

/**
 * Escape a single CSV cell per RFC 4180 with spreadsheet formula-injection
 * neutralization.
 *
 * - Prefixes values beginning with `=`, `+`, `-`, `@`, `\t`, or `\r` with a
 *   leading single quote (`'`) so spreadsheets treat them as literal text.
 * - Quotes cells containing `,`, `"`, `\n`, or `\r` and doubles internal `"`.
 */
export function escapeCsvCell(raw: string | number | null | undefined): string {
  let value = raw === null || raw === undefined ? "" : String(raw);
  if (FORMULA_PREFIX_RE.test(value)) {
    value = `'${value}`;
  }
  if (
    value.includes(",") ||
    value.includes('"') ||
    value.includes("\n") ||
    value.includes("\r")
  ) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Serialize loaded (or filtered) history entries into a spreadsheet-safe
 * RFC 4180 CSV string with stable columns and CRLF line endings.
 */
export function formatHistoryCsv(entries: readonly HistoryOperationEntry[]): string {
  const header = HISTORY_CSV_COLUMNS.join(",");
  const lines = [header];

  for (const entry of entries) {
    const row = toExportedHistoryRow(entry);
    const cells = [
      row.id,
      row.createdAt,
      row.operationType,
      row.direction,
      row.status,
      row.assetCode,
      row.assetIssuer,
      row.amount,
      row.counterparty,
      row.memo,
      row.memoType,
      row.feeStroops,
      row.ledger === null ? "" : String(row.ledger),
      row.txHash,
    ];
    lines.push(cells.map(escapeCsvCell).join(","));
  }

  return `${lines.join("\r\n")}\r\n`;
}

/**
 * Serialize loaded (or filtered) history entries into a deterministic JSON
 * string with exact decimal-string amounts and honest scope metadata.
 */
export function formatHistoryJson(
  entries: readonly HistoryOperationEntry[],
  options: {
    network: string;
    scope: HistoryExportScope;
    loadedCount: number;
    exportedAt?: Date;
  }
): string {
  const payload: HistoryJsonExport = {
    schemaVersion: 1,
    exportedAt: (options.exportedAt ?? new Date()).toISOString(),
    network: options.network,
    scope: options.scope,
    loadedCount: options.loadedCount,
    exportedCount: entries.length,
    entries: entries.map(toExportedHistoryRow),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/**
 * Build a safe download filename containing the network and UTC date,
 * never a secret key or public key.
 */
export function buildHistoryExportFilename(
  format: "csv" | "json",
  network: string,
  now: Date = new Date()
): string {
  const safeNetwork =
    network
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "stellar";
  const datePart = now.toISOString().slice(0, 10);
  return `nyx-activity-${safeNetwork}-${datePart}.${format}`;
}
