// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
import { describe, expect, it } from "vitest";

import {
  deriveAccountLifecycle,
  describeLifecycleError,
  extractHorizonResultCodes,
} from "../lib/stellar/lifecycle";
import { computeReserveBreakdown } from "../lib/stellar/reserves";

/** Account lifecycle states + Horizon error mapping (issue #35). */

const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const LIVE = { baseReserveStroops: 5_000_000n, estimated: false };

function breakdown(
  balances: Parameters<typeof computeReserveBreakdown>[0]["balances"],
  subentries = 0
) {
  return computeReserveBreakdown(
    { subentry_count: subentries, signers: [{}], data: {}, balances },
    LIVE
  );
}

function reserveInfo(b: ReturnType<typeof breakdown>) {
  return {
    totalReserved: b.minimumBalance,
    perEntryReserveXlm: b.baseReserve,
    estimated: b.estimated,
    breakdown: b,
  };
}

describe("deriveAccountLifecycle", () => {
  it("unfunded: starting minimum from supplied base reserve, faucet action", () => {
    const life = deriveAccountLifecycle({
      notFunded: true,
      networkName: "testnet",
      friendbotAvailable: true,
      baseReserveStroops: 5_000_000n,
      baseReserveEstimated: true,
    });
    expect(life.state).toBe("unfunded");
    expect(life.minimumStartingBalance).toBe("1");
    expect(life.baseReserve).toBe("0.5");
    expect(life.estimatedReserve).toBe(true);
    expect(life.description).toContain("1 XLM (estimated)");
    expect(life.description).toContain(
      "address and QR code are public and safe to share"
    );
    expect(life.description).toContain("Horizon may still be catching up");
    expect(life.action).toContain("Friendbot");
    expect(life.canAddTrustline).toBeNull();
  });

  it("unfunded without a base reserve invents no number; mainnet has no faucet", () => {
    const life = deriveAccountLifecycle({
      notFunded: true,
      networkName: "mainnet",
      friendbotAvailable: false,
    });
    expect(life.state).toBe("unfunded");
    expect(life.minimumStartingBalance).toBeNull();
    expect(life.description).toContain("2 × the base reserve");
    expect(life.description).not.toContain("0.5 XLM");
    expect(life.action).not.toContain("Friendbot");
  });

  it("merged-closed: previously funded then missing, lag ambiguity stated", () => {
    const life = deriveAccountLifecycle({
      notFunded: true,
      previouslyFunded: true,
      networkName: "testnet",
      baseReserveStroops: 5_000_000n,
    });
    expect(life.state).toBe("merged-closed");
    expect(life.description).toContain("merged into another account or closed");
    expect(life.description).toContain("Horizon can also lag");
    expect(life.action).toContain("Refresh");
    expect(life.action).toContain("fresh account at the same address");
  });

  it("merged-closed: explicit merged flag wins even with balances present", () => {
    const life = deriveAccountLifecycle({
      merged: true,
      accountKnown: true,
      balances: [{ assetCode: "native", total: "10" }],
    });
    expect(life.state).toBe("merged-closed");
  });

  it("funded-below-reserve: shortfall exact, top-up action", () => {
    const b = breakdown(
      [
        { asset_type: "native", balance: "1.2" },
        {
          asset_type: "credit_alphanum4",
          asset_code: "USDC",
          asset_issuer: ISSUER,
          balance: "0",
        },
      ],
      1
    ); // minimum 1.5, total 1.2
    const life = deriveAccountLifecycle({
      accountKnown: true,
      balances: [
        { assetCode: "native", total: "1.2" },
        { assetCode: "USDC", assetIssuer: ISSUER, total: "0" },
      ],
      reserve: reserveInfo(b),
    });
    expect(life.state).toBe("funded-below-reserve");
    expect(life.minimumBalance).toBe("1.5");
    expect(life.reserveShortfall).toBe("0.3");
    expect(life.availableXlm).toBe("0");
    expect(life.canAddTrustline).toBe(false);
    expect(life.action).toContain("0.3 XLM");
  });

  it("exactly at reserve is funded-ok with zero available, not an error", () => {
    const b = breakdown([{ asset_type: "native", balance: "1" }]);
    const life = deriveAccountLifecycle({
      accountKnown: true,
      balances: [{ assetCode: "native", total: "1" }],
      reserve: reserveInfo(b),
    });
    expect(life.state).toBe("funded-ok");
    expect(life.exactlyAtReserve).toBe(true);
    expect(life.availableXlm).toBe("0");
    expect(life.reserveShortfall).toBe("0");
    expect(life.headline).toContain("exactly at the minimum balance");
    expect(life.description).toContain("not an error");
    expect(life.canAddTrustline).toBe(false);
    expect(life.trustlineReserveShortfall).toBe("0.5");
  });

  it("funded-ok with headroom can add a trustline", () => {
    const b = breakdown([{ asset_type: "native", balance: "100" }]);
    const life = deriveAccountLifecycle({
      accountKnown: true,
      balances: [{ assetCode: "native", total: "100" }],
      reserve: reserveInfo(b),
    });
    expect(life.state).toBe("funded-ok");
    expect(life.availableXlm).toBe("99");
    expect(life.canAddTrustline).toBe(true);
    expect(life.blockers).toEqual([]);
  });

  it("funded-ok but short of one more reserve reports trustline shortfall", () => {
    const b = breakdown([{ asset_type: "native", balance: "1.25" }]);
    const life = deriveAccountLifecycle({
      accountKnown: true,
      balances: [{ assetCode: "native", total: "1.25" }],
      reserve: reserveInfo(b),
    });
    expect(life.state).toBe("funded-ok");
    expect(life.canAddTrustline).toBe(false);
    expect(life.trustlineReserveShortfall).toBe("0.25");
    expect(life.action).toContain("0.25 XLM");
  });

  it("trustline-blocked (add): intent-scoped, exact top-up", () => {
    const b = breakdown([{ asset_type: "native", balance: "1" }]);
    const life = deriveAccountLifecycle({
      accountKnown: true,
      balances: [{ assetCode: "native", total: "1" }],
      reserve: reserveInfo(b),
      trustlineIntent: { kind: "add", assetCode: "USDC", assetIssuer: ISSUER },
    });
    expect(life.state).toBe("trustline-blocked");
    expect(life.description).toContain("0.5 XLM");
    expect(life.action).toContain("Top up at least 0.5 XLM");
  });

  it("trustline-blocked (add): already trusted same code+issuer", () => {
    const b = breakdown(
      [
        { asset_type: "native", balance: "100" },
        {
          asset_type: "credit_alphanum4",
          asset_code: "USDC",
          asset_issuer: ISSUER,
          balance: "5",
        },
      ],
      1
    );
    const life = deriveAccountLifecycle({
      accountKnown: true,
      balances: [
        { assetCode: "native", total: "100" },
        { assetCode: "USDC", assetIssuer: ISSUER, total: "5" },
      ],
      reserve: reserveInfo(b),
      trustlineIntent: { kind: "add", assetCode: "USDC", assetIssuer: ISSUER },
    });
    expect(life.state).toBe("trustline-blocked");
    expect(life.description).toContain("already trusts USDC");
  });

  it("trustline-blocked (remove): non-zero balance and offer liabilities", () => {
    const b = breakdown(
      [
        { asset_type: "native", balance: "100" },
        {
          asset_type: "credit_alphanum4",
          asset_code: "USDC",
          asset_issuer: ISSUER,
          balance: "5",
        },
      ],
      1
    );
    const balances = [
      { assetCode: "native", total: "100" },
      { assetCode: "USDC", assetIssuer: ISSUER, total: "5" },
    ];
    const life = deriveAccountLifecycle({
      accountKnown: true,
      balances,
      reserve: reserveInfo(b),
      trustlineIntent: { kind: "remove", assetCode: "USDC", assetIssuer: ISSUER },
    });
    expect(life.state).toBe("trustline-blocked");
    expect(life.description).toContain("still holds 5 USDC");
    expect(life.blockedTrustlineRemovals).toHaveLength(1);

    const zeroWithOffers = deriveAccountLifecycle({
      accountKnown: true,
      balances: [
        { assetCode: "native", total: "100" },
        {
          assetCode: "USDC",
          assetIssuer: ISSUER,
          total: "0",
          buyingLiabilities: "2",
        },
      ],
      reserve: reserveInfo(b),
    });
    expect(zeroWithOffers.blockedTrustlineRemovals[0]?.reason).toContain("open-offer");
  });

  it("removing a zero trustline is not blocked, even below reserve", () => {
    const b = breakdown(
      [
        { asset_type: "native", balance: "1.2" },
        {
          asset_type: "credit_alphanum4",
          asset_code: "USDC",
          asset_issuer: ISSUER,
          balance: "0",
        },
      ],
      1
    );
    const life = deriveAccountLifecycle({
      accountKnown: true,
      balances: [
        { assetCode: "native", total: "1.2" },
        { assetCode: "USDC", assetIssuer: ISSUER, total: "0" },
      ],
      reserve: reserveInfo(b),
      trustlineIntent: { kind: "remove", assetCode: "USDC", assetIssuer: ISSUER },
    });
    expect(life.state).toBe("funded-below-reserve");
    expect(life.blockedTrustlineRemovals).toEqual([]);
  });

  it("raw Horizon account lines are accepted", () => {
    const b = breakdown([{ asset_type: "native", balance: "2" }]);
    const life = deriveAccountLifecycle({
      account: { balances: [{ asset_type: "native", balance: "2.0000000" }] },
      reserve: reserveInfo(b),
    });
    expect(life.state).toBe("funded-ok");
    expect(life.xlmTotal).toBe("2");
  });

  it("reserve copy follows a changed base reserve with no code change", () => {
    const doubled = computeReserveBreakdown(
      {
        subentry_count: 0,
        signers: [{}],
        data: {},
        balances: [{ asset_type: "native", balance: "2" }],
      },
      { baseReserveStroops: 10_000_000n, estimated: false }
    );
    const life = deriveAccountLifecycle({
      accountKnown: true,
      balances: [{ assetCode: "native", total: "2" }],
      reserve: reserveInfo(doubled),
    });
    expect(life.exactlyAtReserve).toBe(true);
    expect(life.minimumBalance).toBe("2");
    expect(life.baseReserve).toBe("1");
    expect(life.trustlineReserveShortfall).toBe("1");
    expect(life.description).not.toContain("0.5");
  });
});

function horizonError(transaction: string, operations: string[]) {
  return {
    response: { status: 400 },
    extras: { result_codes: { transaction, operations } },
  };
}

describe("describeLifecycleError", () => {
  it("destination unfunded: explained, with starting minimum, code last", () => {
    const out = describeLifecycleError(horizonError("tx_failed", ["op_no_destination"]), {
      context: "send",
      baseReserveXlm: "0.5",
      networkName: "testnet",
    });
    expect(out).toContain("destination account does not exist");
    expect(out).toContain("at least 1 XLM");
    expect(out).toContain("Friendbot");
    expect(out?.endsWith("(network code: op_no_destination)")).toBe(true);
  });

  it("insufficient reserve for a trustline uses live reserve figures", () => {
    const out = describeLifecycleError(horizonError("tx_failed", ["op_low_reserve"]), {
      context: "add-trustline",
      baseReserveXlm: "1",
      minimumBalanceXlm: "4",
    });
    expect(out).toContain("minimum XLM reserve");
    expect(out).toContain("your minimum balance is 4 XLM");
    expect(out).toContain("each trustline");
    expect(out).toContain("1 XLM");
    expect(out).not.toContain("0.5");
  });

  it("removal blocked codes explain zero-balance rule", () => {
    for (const code of ["op_invalid_limit", "op_cannot_delete"]) {
      const out = describeLifecycleError(horizonError("tx_failed", [code]), {
        context: "remove-trustline",
      });
      expect(out).toContain("zero balance");
      expect(out).toContain(code);
    }
  });

  it("merged/closed operation codes are explained", () => {
    expect(
      describeLifecycleError(horizonError("tx_failed", ["op_has_sub_entries"]))
    ).toContain("cannot be merged or closed");
    expect(
      describeLifecycleError(horizonError("tx_failed", ["op_no_account"]))
    ).toContain("merge does not exist");
    expect(
      describeLifecycleError(horizonError("tx_failed", ["op_already_exists"]), {
        context: "fund",
      })
    ).toContain("already exists");
  });

  it("common payment/trustline codes all map to actionable copy", () => {
    const cases: Array<[string, RegExp]> = [
      ["op_underfunded", /not have enough/],
      ["op_no_trust", /does not have a trustline/],
      ["op_src_no_trust", /Your account does not have a trustline/],
      ["op_line_full", /limit .* full/],
      ["op_not_authorized", /not authorized/],
      ["op_no_issuer", /issuer account .* does not exist/],
      ["op_self_not_allowed", /asset you issue yourself/],
      ["op_too_many_subentries", /too many sub-entries/],
      ["op_malformed", /malformed/],
    ];
    for (const [code, pattern] of cases) {
      const out = describeLifecycleError(horizonError("tx_failed", [code]), {
        context: "send",
      });
      expect(out, code).toMatch(pattern);
      expect(out, code).toContain(`(network code: ${code})`);
    }
  });

  it("transaction codes map, and specific tx codes win over ops", () => {
    expect(
      describeLifecycleError(horizonError("tx_bad_seq", ["op_underfunded"]))
    ).toMatch(/changed since this was prepared/);
    expect(
      describeLifecycleError(horizonError("tx_no_source_account", []), {
        baseReserveXlm: "0.5",
      })
    ).toMatch(/sending account does not exist/);
    expect(describeLifecycleError(horizonError("tx_insufficient_balance", []))).toMatch(
      /not have enough XLM/
    );
  });

  it("unknown codes are never shown unexplained", () => {
    const out = describeLifecycleError(horizonError("tx_failed", ["op_some_new_code"]));
    expect(out).toContain("does not have specific guidance");
    expect(out).toContain("do not resubmit blindly");
    expect(out).toContain("op_some_new_code");
  });

  it("404 in history/account context is honest about unfunded vs merged vs lag", () => {
    const out = describeLifecycleError(
      { response: { status: 404 } },
      { context: "history", networkName: "testnet" }
    );
    expect(out).toContain("no record of this account");
    expect(out).toContain("merged or closed");
    expect(out).toContain("catching up");
  });

  it("AccountNotFundedError shape maps to funding guidance", () => {
    const out = describeLifecycleError(
      { name: "AccountNotFundedError", message: "raw" },
      { baseReserveXlm: "0.5", estimatedReserve: true }
    );
    expect(out).toContain("at least 1 XLM (estimated)");
    expect(out).toContain("refresh before funding again");
  });

  it("known builder messages are rewritten without stale hard-coded reserves", () => {
    const destination = describeLifecycleError(
      new Error(
        "The destination account does not exist yet. It must be funded (at least 1 XLM) before it can receive assets."
      ),
      { context: "send", baseReserveXlm: "1", networkName: "testnet" }
    );
    expect(destination).toContain("at least 2 XLM");
    expect(destination).not.toContain("at least 1 XLM");

    const reserve = describeLifecycleError(
      new Error(
        "This would drop the account below the minimum XLM reserve. Leave at least 1 XLM plus 0.5 XLM per trustline."
      ),
      { context: "send", baseReserveXlm: "1", minimumBalanceXlm: "4" }
    );
    expect(reserve).toContain("minimum balance is 4 XLM");
    expect(reserve).not.toContain("0.5");

    const removal = describeLifecycleError(
      new Error(
        "You can only remove a trustline when its balance is zero. Send or swap the remaining balance first."
      ),
      { context: "remove-trustline" }
    );
    expect(removal).toContain("cannot be removed yet");
  });

  it("non-lifecycle errors return null for the friendly fallback", () => {
    expect(describeLifecycleError(new Error("Amount exceeds your balance."))).toBeNull();
    expect(describeLifecycleError(null)).toBeNull();
    expect(describeLifecycleError({ response: { status: 429 } })).toBeNull();
  });

  it("extracts codes from nested response/cause shapes, ignoring payloads", () => {
    const nested = new Error("wrapped", {
      cause: {
        response: {
          status: 400,
          data: {
            extras: {
              result_codes: { transaction: "tx_failed", operations: ["op_low_reserve"] },
              envelope_xdr: "AAAAsecret",
            },
          },
        },
      },
    });
    expect(extractHorizonResultCodes(nested)).toEqual({
      transaction: "tx_failed",
      operations: ["op_low_reserve"],
    });
    const out = describeLifecycleError(nested, { context: "add-trustline" });
    expect(out).not.toContain("AAAAsecret");
  });
});
