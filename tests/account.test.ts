// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrKey } from "@stellar/stellar-sdk";

// Mock the Horizon client before importing the module under test, so the
// suite is fully offline. `account.ts` (and `reserves.ts`, which it uses)
// import `horizon` and `withTimeout` from here; the real retry policy in
// `retry.ts` deliberately does not, so retry interaction is exercised for
// real against these mocked responses.
const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  accountId: vi.fn(),
  withTimeout: vi.fn((promise: Promise<unknown>) => promise),
}));

vi.mock("../lib/stellar/client", () => ({
  horizon: {
    accounts: () => ({ accountId: mocks.accountId }),
    ledgers: () => ({
      order: () => ({ limit: () => ({ call: vi.fn() }) }),
    }),
  },
  withTimeout: mocks.withTimeout,
  MIN_REFRESH_INTERVAL_MS: 10_000,
  HORIZON_TIMEOUT_MS: 15_000,
}));

import {
  AccountNotFundedError,
  getBalances,
  getReserveInfo,
  loadAccount,
  PER_ENTRY_RESERVE_XLM,
  type AccountRecord,
} from "../lib/stellar/account";

const PUBLIC_KEY = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(1));
const ISSUER = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(2));
const OTHER_ISSUER = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(3));
const UNLIMITED_LIMIT = "922337203685.4775807";

type RawBalance = Record<string, unknown>;

function native(balance: string, extra: RawBalance = {}): RawBalance {
  return { asset_type: "native", balance, ...extra };
}

function issued(
  balance: string,
  extra: RawBalance = {},
  assetCode = "USDC",
  assetIssuer: string = ISSUER
): RawBalance {
  return {
    asset_type: assetCode.length <= 4 ? "credit_alphanum4" : "credit_alphanum12",
    asset_code: assetCode,
    asset_issuer: assetIssuer,
    balance,
    limit: UNLIMITED_LIMIT,
    buying_liabilities: "0.0000000",
    selling_liabilities: "0.0000000",
    ...extra,
  };
}

function accountRecord(
  balances: RawBalance[],
  overrides: Record<string, unknown> = {}
): AccountRecord {
  return {
    id: PUBLIC_KEY,
    account_id: PUBLIC_KEY,
    sequence: "123456789012345678",
    subentry_count: 0,
    num_sponsoring: 0,
    num_sponsored: 0,
    signers: [{ key: PUBLIC_KEY, weight: 1, type: "ed25519_public_key" }],
    data: {},
    balances,
    ...overrides,
  } as unknown as AccountRecord;
}

/** Shaped like a Horizon/axios error carrying an HTTP status. */
function httpError(status: number, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, data: { title: "Resource Missing", status } },
    ...extra,
  });
}

beforeEach(() => {
  mocks.call.mockReset();
  mocks.accountId.mockReset().mockImplementation(() => ({ call: mocks.call }));
  mocks.withTimeout
    .mockReset()
    .mockImplementation((promise: Promise<unknown>) => promise);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("loadAccount", () => {
  it("returns the Horizon record untouched, incl. id and sequence passthrough", async () => {
    const record = accountRecord([native("100.0000000"), issued("5.0000000")], {
      // Horizon adds fields over time; unknown fields must not break loading.
      future_horizon_field: { nested: true },
    });
    mocks.call.mockResolvedValue(record);

    await expect(loadAccount(PUBLIC_KEY)).resolves.toBe(record);
    expect(mocks.accountId).toHaveBeenCalledTimes(1);
    expect(mocks.accountId).toHaveBeenCalledWith(PUBLIC_KEY);
    expect(mocks.call).toHaveBeenCalledTimes(1);
    expect(record.id).toBe(PUBLIC_KEY);
    expect(record.sequence).toBe("123456789012345678");
  });

  it("maps a 404 to AccountNotFundedError and does not retry it", async () => {
    mocks.call.mockRejectedValue(httpError(404));

    const error = await loadAccount(PUBLIC_KEY).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AccountNotFundedError);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).toBe("AccountNotFundedError");
    // The key is truncated in the message, never echoed in full.
    expect((error as Error).message).toContain(
      `${PUBLIC_KEY.slice(0, 8)}…${PUBLIC_KEY.slice(-4)}`
    );
    expect((error as Error).message).not.toContain(PUBLIC_KEY);
    expect((error as Error).message).toMatch(/does not exist on the network yet/);
    expect(mocks.call).toHaveBeenCalledTimes(1);
  });

  it("treats a merged/deleted account's 404 the same as unfunded", async () => {
    // Horizon cannot distinguish "never funded" from "merged away": both are
    // a plain 404 on the account endpoint, and the UI copy covers both.
    mocks.call.mockRejectedValue(httpError(404));
    await expect(loadAccount(PUBLIC_KEY)).rejects.toBeInstanceOf(AccountNotFundedError);
  });

  it("distinguishes network failure from unfunded and retries it", async () => {
    vi.useFakeTimers();
    const record = accountRecord([native("1.0000000")]);
    mocks.call
      .mockRejectedValueOnce(
        Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })
      )
      .mockRejectedValueOnce(httpError(503))
      .mockResolvedValue(record);

    const promise = loadAccount(PUBLIC_KEY);
    const assertion = expect(promise).resolves.toBe(record);
    // Backoff is 400ms then 800ms (READ_RETRY_BASE_DELAY_MS doubling).
    await vi.advanceTimersByTimeAsync(400 + 800);
    await assertion;
    expect(mocks.call).toHaveBeenCalledTimes(3);
  });

  it("gives up after the retry budget with a plain-language error", async () => {
    vi.useFakeTimers();
    mocks.call.mockRejectedValue(httpError(429));

    const promise = loadAccount(PUBLIC_KEY);
    const assertion = expect(promise).rejects.toThrow(/rate-limiting/);
    await vi.advanceTimersByTimeAsync(400 + 800);
    await assertion;
    expect(mocks.call).toHaveBeenCalledTimes(3);
    await expect(promise).rejects.not.toBeInstanceOf(AccountNotFundedError);
  });

  it("maps an exhausted 5xx to a server-trouble message, not unfunded", async () => {
    vi.useFakeTimers();
    mocks.call.mockRejectedValue(httpError(502));

    const promise = loadAccount(PUBLIC_KEY);
    const assertion = expect(promise).rejects.toThrow(/having trouble responding/);
    await vi.advanceTimersByTimeAsync(400 + 800);
    await assertion;
    expect(mocks.call).toHaveBeenCalledTimes(3);
  });

  it("does not retry a non-retryable 400 and does not leak the raw payload", async () => {
    const secret = StrKey.encodeEd25519SecretSeed(new Uint8Array(32).fill(9));
    mocks.call.mockRejectedValue(
      httpError(400, { response: { status: 400, data: { detail: secret } } })
    );

    const error = await loadAccount(PUBLIC_KEY).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(AccountNotFundedError);
    expect((error as Error).message).toMatch(/Could not reach the Stellar network/);
    expect((error as Error).message).not.toContain(secret);
    expect(mocks.call).toHaveBeenCalledTimes(1);
  });

  it("surfaces a timeout as a timeout, never as unfunded, without retrying", async () => {
    mocks.call.mockResolvedValue(accountRecord([native("1")]));
    mocks.withTimeout.mockImplementation(() =>
      Promise.reject(
        Object.assign(
          new Error("The Stellar network took too long to respond (over 15s)."),
          {
            name: "HorizonTimeoutError",
          }
        )
      )
    );

    const error = await loadAccount(PUBLIC_KEY).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(AccountNotFundedError);
    expect((error as Error).message).toMatch(/took too long/);
    expect(mocks.call).toHaveBeenCalledTimes(1);
  });

  it("only a numeric response.status of 404 means unfunded", async () => {
    // A stringly-typed or nested status is not trusted as a 404: the safe
    // failure is the generic connection error, not a phantom unfunded state.
    mocks.call.mockRejectedValue({
      response: { status: "404", data: { status: 404 } },
      message: "not found-ish",
    });
    const error = await loadAccount(PUBLIC_KEY).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(AccountNotFundedError);
    expect((error as Error).message).toMatch(/Could not reach/);
    expect(mocks.call).toHaveBeenCalledTimes(1);
  });

  it("KNOWN GAP pin: a malformed success payload is passed through unvalidated", async () => {
    // loadAccount does not validate the record shape. A 200 with a broken
    // body resolves as-is and only fails later, in getBalances (pinned
    // below). Documented for the PR; not fixed here per issue scope.
    const malformed = { id: PUBLIC_KEY, balances: "not-an-array" };
    mocks.call.mockResolvedValue(malformed);
    await expect(loadAccount(PUBLIC_KEY)).resolves.toBe(malformed);

    mocks.call.mockResolvedValue(null);
    await expect(loadAccount(PUBLIC_KEY)).resolves.toBeNull();
  });
});

describe("getBalances", () => {
  it("parses native and issued balances exactly, preserving Horizon order", () => {
    const account = accountRecord(
      [
        issued("5.0000000"),
        native("100.1234567"),
        issued("0.0000001", {}, "LONGASSET123", OTHER_ISSUER),
      ],
      { subentry_count: 2 }
    );

    const balances = getBalances(account);
    expect(balances.map((b) => b.assetCode)).toEqual(["USDC", "native", "LONGASSET123"]);
    expect(balances[0]).toEqual({
      assetCode: "USDC",
      assetIssuer: ISSUER,
      total: "5.0000000",
      limit: UNLIMITED_LIMIT,
      sellingLiabilities: "0.0000000",
      buyingLiabilities: "0.0000000",
      available: "5.0000000",
    });
    expect(balances[1].total).toBe("100.1234567");
    expect(balances[1].assetIssuer).toBeUndefined();
    expect(balances[1].limit).toBeUndefined();
    expect(balances[2].total).toBe("0.0000001");
  });

  it("keeps 7-decimal and int64-max values exact as decimal strings", () => {
    const account = accountRecord([
      native("922337203685.4775807"),
      issued("922337203685.4775807", {
        selling_liabilities: "0.0000001",
        buying_liabilities: "123456789.1234567",
      }),
    ]);
    const reserve = getReserveInfo(account);
    const [xlm, usdc] = getBalances(account, reserve.breakdown);

    expect(xlm.total).toBe("922337203685.4775807");
    // Available is BigInt stroop math, not float: max − 1 XLM reserve.
    expect(xlm.available).toBe("922337203684.4775807");
    expect(usdc.total).toBe("922337203685.4775807");
    expect(usdc.available).toBe("922337203685.4775806");
    expect(usdc.buyingLiabilities).toBe("123456789.1234567");
    expect(usdc.limit).toBe(UNLIMITED_LIMIT);
  });

  it("keeps same-code assets from different issuers distinct, incl. available", () => {
    const account = accountRecord([
      native("10.0000000"),
      issued("10.0000000", { selling_liabilities: "1.0000000" }),
      issued(
        "20.0000000",
        { selling_liabilities: "5.0000000", limit: "25.0000000" },
        "USDC",
        OTHER_ISSUER
      ),
    ]);
    const reserve = getReserveInfo(account);
    const usdc = getBalances(account, reserve.breakdown).filter(
      (b) => b.assetCode === "USDC"
    );

    expect(usdc).toHaveLength(2);
    expect(usdc[0]).toMatchObject({ assetIssuer: ISSUER, available: "9" });
    expect(usdc[1]).toMatchObject({
      assetIssuer: OTHER_ISSUER,
      available: "15",
      limit: "25.0000000",
    });
  });

  it("surfaces zero balances and zero/at-limit trustlines", () => {
    const account = accountRecord([
      native("0.0000000"),
      issued("0.0000000", { limit: "0.0000000" }),
      issued("100.0000000", { limit: "100.0000000" }, "EURC", OTHER_ISSUER),
    ]);
    const balances = getBalances(account);
    expect(balances.map((b) => b.total)).toEqual([
      "0.0000000",
      "0.0000000",
      "100.0000000",
    ]);
    expect(balances[1].limit).toBe("0.0000000");
    expect(balances[2].limit).toBe("100.0000000");
  });

  it('defaults missing liabilities to "0" and carries present ones exactly', () => {
    const account = accountRecord([
      { asset_type: "native", balance: "10.0000000" },
      {
        asset_type: "credit_alphanum4",
        asset_code: "USDC",
        asset_issuer: ISSUER,
        balance: "10.0000000",
        limit: "100.0000000",
        selling_liabilities: "2.5000000",
        buying_liabilities: "1.2500000",
      },
    ]);
    const [xlm, usdc] = getBalances(account);
    expect(xlm.sellingLiabilities).toBe("0");
    expect(xlm.buyingLiabilities).toBe("0");
    expect(usdc.sellingLiabilities).toBe("2.5000000");
    expect(usdc.buyingLiabilities).toBe("1.2500000");
  });

  it("skips liquidity-pool share entries wherever they appear", () => {
    const account = accountRecord([
      { asset_type: "liquidity_pool", balance: "3.0000000", liquidity_pool_id: "p" },
      native("10.0000000"),
      { asset_type: "liquidity_pool", balance: "1.0000000", liquidity_pool_id: "q" },
      issued("5.0000000"),
    ]);
    expect(getBalances(account).map((b) => b.assetCode)).toEqual(["native", "USDC"]);
  });

  it("does not mutate the account record", () => {
    const account = accountRecord([native("10.0000000"), issued("5.0000000")]);
    const before = JSON.stringify(account);
    getBalances(account, getReserveInfo(account).breakdown);
    expect(JSON.stringify(account)).toBe(before);
  });

  it("KNOWN GAP pin: without a breakdown, available ignores selling liabilities", () => {
    // Callers must pass the reserve breakdown (WalletProvider does). Without
    // it, `available` falls back to the raw total even when part is
    // committed to open offers. Pinned so a fix flips this test visibly.
    const account = accountRecord([
      issued("10.0000000", { selling_liabilities: "3.0000000" }),
    ]);
    expect(getBalances(account)[0].available).toBe("10.0000000");
    const reserve = getReserveInfo(account);
    expect(getBalances(account, reserve.breakdown)[0].available).toBe("7");
  });

  it("tolerates partial issued lines: missing code, issuer, and limit", () => {
    const account = accountRecord([
      { asset_type: "credit_alphanum4", balance: "1.0000000" },
      // A future/unknown asset_type is treated as an issued line, not dropped.
      { asset_type: "contract", asset_code: "FUTURE", balance: "2.0000000" },
    ]);
    const balances = getBalances(account);
    expect(balances[0].assetCode).toBe("?");
    expect(balances[0].assetIssuer).toBeUndefined();
    expect(balances[0].limit).toBeUndefined();
    expect(balances[1].assetCode).toBe("FUTURE");
  });

  it("ignores stray code/issuer/limit fields on the native line", () => {
    const account = accountRecord([
      native("10.0000000", {
        asset_code: "XLM",
        asset_issuer: ISSUER,
        limit: "5.0000000",
      }),
    ]);
    const [xlm] = getBalances(account);
    expect(xlm.assetCode).toBe("native");
    expect(xlm.assetIssuer).toBeUndefined();
    expect(xlm.limit).toBeUndefined();
  });

  it("passes scientific-notation balance strings through untouched", () => {
    // Horizon never sends these, but getBalances itself does no parsing, so
    // the string reaches the UI verbatim. The reserve path is stricter and
    // throws instead — pinned in the malformed-payload suite below.
    const account = accountRecord([native("1e3"), issued("2.5E-7")]);
    expect(getBalances(account).map((b) => b.total)).toEqual(["1e3", "2.5E-7"]);
  });

  it("KNOWN GAP pin: duplicate asset entries are preserved, sharing one available", () => {
    // Horizon should never emit duplicates. If it did, both rows survive and
    // both take the first breakdown match's available — the second row's
    // available is therefore wrong. Pinned, not silently de-duplicated.
    const account = accountRecord([
      native("10.0000000"),
      issued("5.0000000"),
      issued("7.0000000"),
    ]);
    const reserve = getReserveInfo(account);
    const usdc = getBalances(account, reserve.breakdown).filter(
      (b) => b.assetCode === "USDC"
    );
    expect(usdc.map((b) => b.total)).toEqual(["5.0000000", "7.0000000"]);
    expect(usdc.map((b) => b.available)).toEqual(["5", "5"]);
  });
});

describe("getReserveInfo (account wrapper)", () => {
  it("defaults to the labelled estimated fallback reserve", () => {
    const info = getReserveInfo(accountRecord([native("100.0000000")]));
    expect(PER_ENTRY_RESERVE_XLM).toBe("0.5");
    expect(info).toMatchObject({
      baseReserveXlm: "1",
      perEntryReserveXlm: "0.5",
      subentryCount: 0,
      totalReserved: "1.0000000",
      estimated: true,
    });
    expect(info.breakdown?.estimated).toBe(true);
  });

  it("uses live params when given and formats totalReserved to 7 decimals", () => {
    const account = accountRecord([native("100.0000000")], { subentry_count: 2 });
    const info = getReserveInfo(account, {
      baseReserveStroops: 10_000_000n,
      estimated: false,
    });
    expect(info).toMatchObject({
      baseReserveXlm: "2",
      perEntryReserveXlm: "1",
      subentryCount: 2,
      totalReserved: "4.0000000",
      estimated: false,
    });
  });

  it("accounts for sponsorship and missing subentry_count", () => {
    const sponsored = accountRecord([native("100.0000000")], {
      subentry_count: 4,
      num_sponsored: 2,
      num_sponsoring: 1,
    });
    expect(getReserveInfo(sponsored).totalReserved).toBe("2.5000000");

    const partial = accountRecord([native("100.0000000")], {
      subentry_count: undefined,
    });
    expect(getReserveInfo(partial).subentryCount).toBe(0);
    expect(getReserveInfo(partial).totalReserved).toBe("1.0000000");
  });

  it("formats very large reserve totals exactly", () => {
    const account = accountRecord([native("100.0000000")], {
      subentry_count: 1_000_000,
    });
    expect(getReserveInfo(account).totalReserved).toBe("500001.0000000");
  });

  it("tolerates a missing balances array (unlike getBalances)", () => {
    const partial = accountRecord([], { balances: undefined });
    const info = getReserveInfo(partial);
    expect(info.totalReserved).toBe("1.0000000");
    expect(info.breakdown?.assets).toEqual([]);
  });
});

describe("malformed payloads (known-gap pins)", () => {
  it("KNOWN GAP pin: getBalances throws on missing/non-array balances", () => {
    // Acceptance asks malformed payloads to fail safely; today a missing or
    // non-array `balances` throws a TypeError into the caller. Pinned as a
    // reproduction for maintainer agreement, per issue scope.
    expect(() => getBalances(accountRecord([], { balances: undefined }))).toThrow(
      TypeError
    );
    expect(() => getBalances(accountRecord([], { balances: "nope" }))).toThrow(TypeError);
    expect(() => getBalances(null as unknown as AccountRecord)).toThrow(TypeError);
  });

  it("KNOWN GAP pin: a null balance line throws", () => {
    const account = accountRecord([null as unknown as RawBalance]);
    expect(() => getBalances(account)).toThrow(TypeError);
  });

  it("KNOWN GAP pin: a missing balance field yields undefined total/available", () => {
    const account = accountRecord([{ asset_type: "native" }]);
    const [xlm] = getBalances(account);
    expect(xlm.total).toBeUndefined();
    expect(xlm.available).toBeUndefined();
  });

  it("KNOWN GAP pin: reserve math throws on scientific/non-numeric balances", () => {
    for (const balance of ["1e3", "2.5E-7", "abc", "1,000.0000000"]) {
      expect(() => getReserveInfo(accountRecord([native(balance)]))).toThrow(SyntaxError);
    }
  });

  it("KNOWN GAP pin: an 8-decimal balance is truncated in reserve math", () => {
    // Stellar amounts have at most 7 decimals. An 8th decimal is silently
    // dropped by toStroops rather than rejected: total stays verbatim in
    // getBalances, but available is computed from the truncated value.
    const account = accountRecord([native("1.12345678")]);
    const reserve = getReserveInfo(account);
    const [xlm] = getBalances(account, reserve.breakdown);
    expect(xlm.total).toBe("1.12345678");
    expect(xlm.available).toBe("0.1234567");
  });

  it("KNOWN GAP pin: an empty-string balance is treated as zero in reserve math", () => {
    const account = accountRecord([native("")]);
    const reserve = getReserveInfo(account);
    const [xlm] = getBalances(account, reserve.breakdown);
    expect(xlm.total).toBe("");
    expect(xlm.available).toBe("0");
    expect(reserve.breakdown?.xlm?.shortfall).toBe("1");
  });
});
