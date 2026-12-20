// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
import { describe, expect, it, vi } from "vitest";
import { StrKey } from "@stellar/stellar-sdk";

import {
  createContractWatchlistStore,
  truncateContractId,
  validateWatchlistContractId,
  CONTRACT_WATCHLIST_KEY,
  type WatchlistStorage,
} from "../lib/soroban/assets";
import {
  decodeI128Balance,
  fetchContractBalance,
  fetchContractBalances,
  formatContractBalance,
  type BalanceSimulationTransport,
} from "../lib/soroban/balances";
import type {
  AuthRequirement,
  SimulateParams,
  SimulationPreview,
} from "../lib/soroban/rpc";

/**
 * Issue #68: Soroban token balances via read-only simulation.
 * Fixtures are SimulationPreview values, the shape rpc.ts decodes a
 * simulation response into — no network, no signing, no submission.
 */

const SOURCE = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(1));
const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n));
const TOKEN = contract(7);
const OTHER_TOKEN = contract(8);

function preview(
  typeLabel: string,
  display: string,
  overrides: Partial<SimulationPreview> = {}
): SimulationPreview {
  return {
    latestLedger: 4242,
    result: { typeLabel, display },
    footprint: { readOnly: [], readWrite: [] },
    resourceFeeStroops: "0",
    resourceFeeXlm: "0",
    auth: [],
    restoreNeeded: false,
    warnings: [],
    ...overrides,
  };
}

const authEntry = (needsOtherAccount: boolean): AuthRequirement => ({
  kind: "address",
  address: needsOtherAccount
    ? StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(2))
    : SOURCE,
  needsOtherAccount,
  subInvocations: 0,
  explanation: "fixture",
});

type FixtureValue = SimulationPreview | Error;

/**
 * Transport fixture keyed by `${contractId}:${functionName}` (falling back
 * to bare function name). Unlisted functions throw like a missing SEP-41
 * method would.
 */
function fixture(
  values: Record<string, FixtureValue>
): BalanceSimulationTransport & { simulate: ReturnType<typeof vi.fn> } {
  return {
    simulate: vi.fn(async (params: SimulateParams) => {
      const value =
        values[`${params.contractId}:${params.functionName}`] ??
        values[params.functionName];
      if (value instanceof Error) throw value;
      if (!value) throw new Error(`unknown function: ${params.functionName} not found`);
      return value;
    }),
  };
}

const tokenFixture = (overrides: Record<string, FixtureValue> = {}) =>
  fixture({
    balance: preview("i128", "1234567"),
    decimals: preview("u32", "7"),
    symbol: preview("string", "TOK"),
    name: preview("string", "Example Token"),
    ...overrides,
  });

describe("formatContractBalance / decodeI128Balance (exact i128, no floats)", () => {
  it("formats 0 decimals, sub-unit values, and trims trailing zeroes", () => {
    expect(formatContractBalance("42", 0)).toBe("42");
    expect(formatContractBalance("1", 7)).toBe("0.0000001");
    expect(formatContractBalance("10000000", 7)).toBe("1");
    expect(formatContractBalance("0", 18)).toBe("0");
    expect(formatContractBalance("-1500000", 6)).toBe("-1.5");
  });

  it("keeps large i128 values exact beyond float precision", () => {
    const max = (2n ** 127n - 1n).toString();
    expect(formatContractBalance(max, 0)).toBe(max);
    expect(formatContractBalance("123456789012345678901234567890", 7)).toBe(
      "12345678901234567890123.456789"
    );
    // 2^53 + 1 raw units: a float pipeline would lose the last digit.
    expect(formatContractBalance("9007199254740993", 0)).toBe("9007199254740993");
  });

  it("formats >18 decimals exactly", () => {
    expect(formatContractBalance("1", 19)).toBe("0.0000000000000000001");
    expect(formatContractBalance("10000000000000000000", 19)).toBe("1");
    expect(formatContractBalance("123", 30)).toBe("0.000000000000000000000000000123");
  });

  it("rejects non-integers and out-of-i128-range values", () => {
    expect(() => formatContractBalance("1.5", 7)).toThrow(/integer/);
    expect(() => formatContractBalance((2n ** 127n).toString(), 0)).toThrow(/i128/);
    expect(() => decodeI128Balance(preview("u128", "5"))).toThrow(/i128/);
    expect(() => decodeI128Balance(preview("i128", "1.5"))).toThrow(/not an integer/);
    expect(decodeI128Balance(preview("i128", "-5"))).toBe("-5");
  });
});

describe("fetchContractBalance", () => {
  it("simulates balance(address) and scales by the contract's decimals", async () => {
    const transport = tokenFixture();
    const result = await fetchContractBalance(SOURCE, TOKEN, transport);
    expect(result).toMatchObject({
      status: "ok",
      contractId: TOKEN,
      rawBalance: "1234567",
      formattedBalance: "0.1234567",
      decimals: 7,
      symbol: "TOK",
      name: "Example Token",
      latestLedger: 4242,
      warnings: [],
    });
    // Read-only shape: balance is simulated with the account as the sole
    // address argument; nothing here can sign or submit.
    expect(transport.simulate).toHaveBeenCalledWith({
      source: SOURCE,
      contractId: TOKEN,
      functionName: "balance",
      args: [{ type: "address", value: SOURCE }],
    });
  });

  it("handles 0-decimal and >18-decimal tokens, warning on the latter", async () => {
    const zero = await fetchContractBalance(
      SOURCE,
      TOKEN,
      tokenFixture({ balance: preview("i128", "99"), decimals: preview("u32", "0") })
    );
    expect(zero).toMatchObject({ status: "ok", formattedBalance: "99", decimals: 0 });

    const many = await fetchContractBalance(
      SOURCE,
      TOKEN,
      tokenFixture({
        balance: preview("i128", "15000000000000000000"),
        decimals: preview("u32", "19"),
      })
    );
    expect(many).toMatchObject({ status: "ok", formattedBalance: "1.5", decimals: 19 });
    if (many.status === "ok") {
      expect(many.warnings.join(" ")).toMatch(/19 decimal places, which is unusual/);
    }
  });

  it("shows raw units with a warning when decimals are unreadable or absurd", async () => {
    const missing = await fetchContractBalance(
      SOURCE,
      TOKEN,
      tokenFixture({ decimals: new Error("unknown function: decimals not found") })
    );
    expect(missing).toMatchObject({
      status: "ok",
      rawBalance: "1234567",
      formattedBalance: null,
    });
    if (missing.status === "ok") {
      expect(missing.warnings.join(" ")).toMatch(/raw units/);
    }

    const absurd = await fetchContractBalance(
      SOURCE,
      TOKEN,
      tokenFixture({ decimals: preview("u32", "300") })
    );
    expect(absurd).toMatchObject({ status: "ok", formattedBalance: null, decimals: 300 });
  });

  it("isolates metadata failures: a lying/missing symbol never hides the balance or id", async () => {
    const result = await fetchContractBalance(
      SOURCE,
      TOKEN,
      tokenFixture({
        symbol: preview("string", "USDC"), // impersonation attempt
        name: new Error("boom"),
      })
    );
    // Symbol is passed through as untrusted display data only; identity
    // remains the contract id, which the UI always shows.
    expect(result).toMatchObject({ status: "ok", symbol: "USDC", contractId: TOKEN });
    if (result.status === "ok") expect(result.name).toBeUndefined();
  });

  it("sanitizes contract-reported symbol/name text", async () => {
    const result = await fetchContractBalance(
      SOURCE,
      TOKEN,
      tokenFixture({
        symbol: preview("string", "EVIL\u0000\u001fTOKEN"),
        name: preview("string", "x".repeat(200)),
      })
    );
    if (result.status !== "ok") throw new Error("expected ok");
    expect(result.symbol).toBe("EVILTOKEN");
    expect(result.name).toHaveLength(64);
  });

  it("explains an archived contract instead of showing a restore-assumed balance", async () => {
    const result = await fetchContractBalance(
      SOURCE,
      TOKEN,
      tokenFixture({ balance: preview("i128", "500", { restoreNeeded: true }) })
    );
    expect(result).toMatchObject({ status: "error", kind: "archived" });
    if (result.status === "error") {
      expect(result.message).toMatch(/archived/);
      expect(result.message).toMatch(/does not restore/);
    }

    const thrown = await fetchContractBalance(
      SOURCE,
      TOKEN,
      tokenFixture({
        balance: new Error("The contract call would fail: entry is archived"),
      })
    );
    expect(thrown).toMatchObject({ status: "error", kind: "archived" });
  });

  it("treats simulation requiring auth entries as an error state, signing nothing", async () => {
    const own = await fetchContractBalance(
      SOURCE,
      TOKEN,
      tokenFixture({ balance: preview("i128", "5", { auth: [authEntry(false)] }) })
    );
    expect(own).toMatchObject({ status: "error", kind: "auth-required" });
    if (own.status === "error") expect(own.message).toMatch(/Nothing was signed/);

    const other = await fetchContractBalance(
      SOURCE,
      TOKEN,
      tokenFixture({ balance: preview("i128", "5", { auth: [authEntry(true)] }) })
    );
    expect(other).toMatchObject({ status: "error", kind: "auth-required" });
    if (other.status === "error") expect(other.message).toMatch(/different account/);
  });

  it("rejects invalid contract ids and non-token results without simulating", async () => {
    const transport = tokenFixture();
    const invalid = await fetchContractBalance(SOURCE, SOURCE, transport);
    expect(invalid).toMatchObject({ status: "error", kind: "invalid-contract" });
    expect(transport.simulate).not.toHaveBeenCalled();

    const wrongType = await fetchContractBalance(
      SOURCE,
      TOKEN,
      tokenFixture({ balance: preview("string", "lots") })
    );
    expect(wrongType).toMatchObject({ status: "error", kind: "invalid-result" });
  });

  it("maps missing balance function / unreachable RPC to plain language", async () => {
    const missing = await fetchContractBalance(SOURCE, TOKEN, fixture({}));
    expect(missing).toMatchObject({ status: "error", kind: "simulation-failed" });
    if (missing.status === "error") {
      expect(missing.message).toMatch(/does not expose a SEP-41 balance/);
    }

    const down = await fetchContractBalance(
      SOURCE,
      TOKEN,
      tokenFixture({
        balance: new Error("The Soroban RPC server could not be reached."),
      })
    );
    if (down.status === "error") expect(down.message).toMatch(/could not be reached/);
    else throw new Error("expected error");
  });
});

describe("fetchContractBalances (isolation + bounded concurrency)", () => {
  it("one bad contract does not blank the list; order is preserved", async () => {
    const transport = fixture({
      [`${TOKEN}:balance`]: preview("i128", "7000000"),
      [`${TOKEN}:decimals`]: preview("u32", "7"),
      [`${TOKEN}:symbol`]: preview("string", "TOK"),
      [`${OTHER_TOKEN}:balance`]: new Error("entry is archived"),
    });
    const seen: string[] = [];
    const results = await fetchContractBalances(SOURCE, [OTHER_TOKEN, TOKEN], {
      transport,
      onResult: (result) => seen.push(result.contractId),
    });
    expect(results.map((r) => r.contractId)).toEqual([OTHER_TOKEN, TOKEN]);
    expect(results[0]).toMatchObject({ status: "error", kind: "archived" });
    expect(results[1]).toMatchObject({ status: "ok", formattedBalance: "0.7" });
    expect(seen.sort()).toEqual([OTHER_TOKEN, TOKEN].sort());
  });

  it("de-duplicates ids and bounds in-flight simulations on long watchlists", async () => {
    const ids = Array.from({ length: 12 }, (_, i) => contract(i + 20));
    let inFlight = 0;
    let maxInFlight = 0;
    const transport: BalanceSimulationTransport = {
      simulate: async (params) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        inFlight--;
        if (params.functionName === "balance") return preview("i128", "1");
        if (params.functionName === "decimals") return preview("u32", "0");
        return preview("string", "T");
      },
    };
    const results = await fetchContractBalances(SOURCE, [...ids, ids[0], ` ${ids[1]} `], {
      transport,
      concurrency: 3,
    });
    expect(results).toHaveLength(12);
    expect(results.every((r) => r.status === "ok")).toBe(true);
    // Sequential calls within a contract × 3 workers = at most 3 in flight.
    expect(maxInFlight).toBeLessThanOrEqual(3);
    expect(maxInFlight).toBeGreaterThan(1);
  });

  it("returns an empty list for an empty watchlist without simulating", async () => {
    const transport = tokenFixture();
    await expect(fetchContractBalances(SOURCE, [], { transport })).resolves.toEqual([]);
    expect(transport.simulate).not.toHaveBeenCalled();
  });
});

function memoryStorage(): WatchlistStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

describe("contract watchlist (assets.ts)", () => {
  it("defaults empty — no endorsed tokens — and persists add/remove locally", () => {
    const storage = memoryStorage();
    const store = createContractWatchlistStore("testnet", storage);
    expect(store.list()).toEqual([]);
    store.add(` ${TOKEN} `);
    expect(store.list()).toMatchObject([
      { kind: "soroban-contract", contractId: TOKEN, network: "testnet" },
    ]);
    const reopened = createContractWatchlistStore("testnet", storage);
    expect(reopened.list().map((e) => e.contractId)).toEqual([TOKEN]);
    reopened.remove(TOKEN);
    expect(createContractWatchlistStore("testnet", storage).list()).toEqual([]);
    expect(storage.data.get(CONTRACT_WATCHLIST_KEY)).toContain('"version":1');
  });

  it("validates C-addresses and rejects G-addresses, bad checksums, duplicates", () => {
    const store = createContractWatchlistStore("testnet", memoryStorage());
    expect(() => store.add(SOURCE)).toThrow(/valid Soroban contract id/);
    const corrupt = TOKEN.slice(0, -1) + (TOKEN.endsWith("A") ? "B" : "A");
    expect(() => store.add(corrupt)).toThrow(/valid Soroban contract id/);
    expect(() => validateWatchlistContractId("")).toThrow(/valid Soroban/);
    store.add(TOKEN);
    expect(() => store.add(TOKEN)).toThrow(/already on your watchlist/);
    expect(store.list()).toHaveLength(1);
  });

  it("scopes entries per network and survives corrupt storage", () => {
    const storage = memoryStorage();
    createContractWatchlistStore("testnet", storage).add(TOKEN);
    expect(createContractWatchlistStore("mainnet", storage).list()).toEqual([]);
    // Removing on the wrong network must not delete the testnet entry.
    createContractWatchlistStore("mainnet", storage).remove(TOKEN);
    expect(createContractWatchlistStore("testnet", storage).list()).toHaveLength(1);

    const corrupt = memoryStorage();
    corrupt.setItem(CONTRACT_WATCHLIST_KEY, "{not json");
    const store = createContractWatchlistStore("testnet", corrupt);
    expect(store.list()).toEqual([]);
    expect(store.isPersistent()).toBe(false);
    expect(store.warning()).toMatch(/session only/);
    store.add(TOKEN); // session-only fallback still works
    expect(store.list()).toHaveLength(1);
  });

  it("drops invalid stored entries instead of inventing or crashing", () => {
    const storage = memoryStorage();
    storage.setItem(
      CONTRACT_WATCHLIST_KEY,
      JSON.stringify({
        version: 1,
        entries: [
          { contractId: TOKEN, network: "testnet", addedAt: 1 },
          { contractId: SOURCE, network: "testnet", addedAt: 2 },
          { contractId: OTHER_TOKEN, network: "testnet", addedAt: 3, secret: "nope" },
          { contractId: TOKEN, network: "testnet", addedAt: 4 },
        ],
      })
    );
    const store = createContractWatchlistStore("testnet", storage);
    expect(store.list().map((e) => e.contractId)).toEqual([TOKEN]);
  });

  it("truncates contract ids for display", () => {
    expect(truncateContractId(TOKEN)).toBe(`${TOKEN.slice(0, 6)}…${TOKEN.slice(-4)}`);
  });
});
