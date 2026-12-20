import { describe, expect, it } from "vitest";

import {
  classifyOperationCategory,
  DEFAULT_HISTORY_FILTER,
  filterHistoryEntries,
  getAvailableHistoryAssets,
  hasActiveHistoryFilters,
  historyAssetKey,
  type HistoryFilter,
} from "../lib/history/filter";
import {
  buildHistoryExportFilename,
  escapeCsvCell,
  formatHistoryCsv,
  formatHistoryJson,
  HISTORY_CSV_COLUMNS,
  toExportedHistoryRow,
} from "../lib/history/export";
import type { HistoryOperationEntry } from "../lib/stellar/history";

const ISSUER_A = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const ISSUER_B = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const COUNTERPARTY_1 = "GCEXAMPLECOUNTERPARTY11111111111111111111111111111111111";
const COUNTERPARTY_2 = "GDEXAMPLECOUNTERPARTY22222222222222222222222222222222222";

function makeEntry(
  overrides: Partial<HistoryOperationEntry> = {}
): HistoryOperationEntry {
  return {
    id: "1001",
    hash: "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
    operationType: "payment",
    direction: "received",
    assetCode: "native",
    amount: "12.5000000",
    counterparty: COUNTERPARTY_1,
    createdAt: "2026-12-15T14:30:00Z",
    memo: "Invoice 42",
    memoType: "text",
    successful: true,
    feeCharged: "100",
    ledger: 500000,
    ...overrides,
  };
}

describe("lib/history/filter", () => {
  const sampleEntries: HistoryOperationEntry[] = [
    makeEntry({
      id: "1",
      hash: "aaaa1111bbbb2222",
      operationType: "payment",
      direction: "received",
      assetCode: "native",
      amount: "10",
      counterparty: COUNTERPARTY_1,
      memo: "Coffee ☕",
      createdAt: "2026-12-18T10:00:00Z",
    }),
    makeEntry({
      id: "2",
      hash: "cccc3333dddd4444",
      operationType: "payment",
      direction: "sent",
      assetCode: "USDC",
      assetIssuer: ISSUER_A,
      amount: "25.1234567",
      counterparty: COUNTERPARTY_2,
      memo: "Rent Dec",
      createdAt: "2026-12-15T23:30:00Z",
    }),
    makeEntry({
      id: "3",
      hash: "eeee5555ffff6666",
      operationType: "change_trust",
      direction: "other",
      assetCode: "USDC",
      assetIssuer: ISSUER_B,
      amount: "1000",
      counterparty: ISSUER_B,
      memo: undefined,
      memoType: "none",
      createdAt: "2026-12-12T08:00:00Z",
    }),
    makeEntry({
      id: "4",
      hash: "1111aaaa2222bbbb",
      operationType: "payment",
      direction: "self",
      assetCode: "native",
      amount: "5",
      counterparty: COUNTERPARTY_1,
      memo: "Self transfer",
      createdAt: "2026-12-10T01:00:00Z",
    }),
    makeEntry({
      id: "5",
      hash: "9999888877776666",
      operationType: "create_account",
      direction: "received",
      assetCode: "native",
      amount: "10000",
      counterparty: ISSUER_A,
      memo: undefined,
      memoType: "none",
      createdAt: "2026-12-01T00:00:00Z",
    }),
  ];

  it("classifies operation categories accurately", () => {
    expect(classifyOperationCategory("payment")).toBe("payment");
    expect(classifyOperationCategory("path_payment_strict_send")).toBe("payment");
    expect(classifyOperationCategory("path_payment_strict_receive")).toBe("payment");
    expect(classifyOperationCategory("change_trust")).toBe("trustline");
    expect(classifyOperationCategory("create_account")).toBe("account");
    expect(classifyOperationCategory("account_merge")).toBe("account");
    expect(classifyOperationCategory("future_op")).toBe("other");
  });

  it("extracts sorted unique assets and disambiguates same-code issuers", () => {
    const assets = getAvailableHistoryAssets(sampleEntries);
    expect(assets.map((a) => a.key)).toEqual([
      "native",
      `USDC:${ISSUER_B}`,
      `USDC:${ISSUER_A}`,
    ]);
    expect(assets[0].label).toBe("XLM (native)");
    expect(assets[1].label).toContain("USDC (");
    expect(assets[2].label).toContain("USDC (");
  });

  it("matches search query across counterparty, asset, memo (incl. unicode), and hash prefix", () => {
    const search = (query: string) =>
      filterHistoryEntries(sampleEntries, { ...DEFAULT_HISTORY_FILTER, query }).map(
        (e) => e.id
      );

    expect(search("COUNTERPARTY2")).toEqual(["2"]);
    expect(search("xlm")).toEqual(["1", "4", "5"]);
    expect(search("USDC")).toEqual(["2", "3"]);
    expect(search("☕")).toEqual(["1"]);
    expect(search("eeee5555")).toEqual(["3"]);
    expect(search("nonexistent")).toEqual([]);
  });

  it("combines direction, type, asset, date range, and query with logical AND", () => {
    const filter: HistoryFilter = {
      query: "rent",
      direction: "sent",
      type: "payment",
      asset: historyAssetKey({ assetCode: "USDC", assetIssuer: ISSUER_A }),
      dateFrom: "2026-12-15",
      dateTo: "2026-12-16",
    };
    const result = filterHistoryEntries(sampleEntries, filter, { timeZone: "UTC" });
    expect(result.map((e) => e.id)).toEqual(["2"]);
    expect(hasActiveHistoryFilters(filter)).toBe(true);
    expect(hasActiveHistoryFilters(DEFAULT_HISTORY_FILTER)).toBe(false);
  });

  it("respects timezone boundaries for dateFrom and dateTo", () => {
    // Entry 2 is 2026-12-15T23:30:00Z -> 2026-12-15 in UTC, 2026-12-16 in Asia/Tokyo (+09:00)
    const utcResult = filterHistoryEntries(
      sampleEntries,
      { ...DEFAULT_HISTORY_FILTER, dateFrom: "2026-12-16", dateTo: "2026-12-16" },
      { timeZone: "UTC" }
    );
    expect(utcResult).toEqual([]);

    const tokyoResult = filterHistoryEntries(
      sampleEntries,
      { ...DEFAULT_HISTORY_FILTER, dateFrom: "2026-12-16", dateTo: "2026-12-16" },
      { timeZone: "Asia/Tokyo" }
    );
    expect(tokyoResult.map((e) => e.id)).toEqual(["2"]);
  });

  it("filters 500+ rows cleanly and preserves descending order", () => {
    const many: HistoryOperationEntry[] = Array.from({ length: 600 }, (_, i) =>
      makeEntry({
        id: String(600 - i),
        hash: `hash-${i.toString(16).padStart(4, "0")}`,
        direction: i % 3 === 0 ? "received" : i % 3 === 1 ? "sent" : "self",
        memo: i % 10 === 0 ? `needle-${i}` : "other",
        createdAt: "2026-12-15T12:00:00Z",
      })
    );
    const filtered = filterHistoryEntries(many, {
      ...DEFAULT_HISTORY_FILTER,
      query: "needle-",
      direction: "received",
    });
    expect(filtered.length).toBe(20);
    expect(filtered[0].id).toBe("600");
    expect(filtered[filtered.length - 1].id).toBe("30");
  });
});

describe("lib/history/export", () => {
  it("escapes CSV commas, quotes, newlines, and formula-injection payloads", () => {
    expect(escapeCsvCell("plain text")).toBe("plain text");
    expect(escapeCsvCell("a,b")).toBe('"a,b"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell("line1\nline2")).toBe('"line1\nline2"');
    expect(escapeCsvCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(escapeCsvCell("+SUM(A1:A2)")).toBe("'+SUM(A1:A2)");
    expect(escapeCsvCell("-1+1")).toBe("'-1+1");
    expect(escapeCsvCell("@SUM(1,2)")).toBe('"\'@SUM(1,2)"');
    expect(escapeCsvCell("@SUM(A1:A2)")).toBe("'@SUM(A1:A2)");
    expect(escapeCsvCell("\t=1+1")).toBe("'\t=1+1");
    expect(escapeCsvCell("=1,2")).toBe('"\'=1,2"');
    expect(escapeCsvCell("Coffee ☕ 🎉")).toBe("Coffee ☕ 🎉");
  });

  it("exports CSV with stable headers, ISO timestamps, formula-safe memos, and exact big-decimal amounts", () => {
    const entry = makeEntry({
      id: "42",
      assetCode: "USDC",
      assetIssuer: ISSUER_A,
      amount: "999999999999.1234567",
      memo: '=HYPERLINK("https://evil.example","claim"),\nnow',
      createdAt: "2026-12-20T09:15:30Z",
    });
    const csv = formatHistoryCsv([entry]);
    const [header, ...rest] = csv.trimEnd().split("\r\n");
    expect(header).toBe(HISTORY_CSV_COLUMNS.join(","));
    const body = rest.join("\r\n");
    expect(body).toContain("999999999999.1234567");
    expect(body).toContain("2026-12-20T09:15:30.000Z");
    expect(body).toContain('"\'=HYPERLINK(""https://evil.example"",""claim""),\nnow"');
  });

  it("exports JSON preserving amounts as strings and stripping any non-whitelisted/secret fields", () => {
    const tainted = {
      ...makeEntry({ amount: "9007199254740993.1234567" }),
      secretKey: "SBSECRETKEYTHATMUSTNEVERAPPEARINEXPORT000000000000000000",
      keystore: { ciphertext: "nope" },
    } as HistoryOperationEntry;

    const row = toExportedHistoryRow(tainted);
    expect(Object.keys(row)).not.toContain("secretKey");
    expect(Object.keys(row)).not.toContain("keystore");

    const json = formatHistoryJson([tainted], {
      network: "testnet",
      scope: "filtered",
      loadedCount: 10,
      exportedAt: new Date("2026-12-21T00:00:00Z"),
    });
    expect(json).not.toContain("SBSECRETKEY");
    expect(json).not.toContain("ciphertext");

    const parsed = JSON.parse(json) as {
      schemaVersion: number;
      network: string;
      scope: string;
      loadedCount: number;
      exportedCount: number;
      entries: Array<{ amount: unknown }>;
    };
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.network).toBe("testnet");
    expect(parsed.scope).toBe("filtered");
    expect(parsed.loadedCount).toBe(10);
    expect(parsed.exportedCount).toBe(1);
    expect(typeof parsed.entries[0].amount).toBe("string");
    expect(parsed.entries[0].amount).toBe("9007199254740993.1234567");
  });

  it("builds filenames with network and date, never secrets or public keys", () => {
    const date = new Date("2026-12-21T15:00:00Z");
    expect(buildHistoryExportFilename("csv", "testnet", date)).toBe(
      "nyx-activity-testnet-2026-12-21.csv"
    );
    expect(buildHistoryExportFilename("json", "Stellar Public", date)).toBe(
      "nyx-activity-stellar-public-2026-12-21.json"
    );
  });
});
