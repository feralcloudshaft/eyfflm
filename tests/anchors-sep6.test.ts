// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";

import { checkLimits, computeFee, normalizeAnchorInfo } from "../lib/anchors/fees";
import { Sep6Client, sep6ErrorResult } from "../lib/anchors/sep6";
import type { AnchorConfig } from "../lib/anchors/sep24";
import { toStroops } from "../lib/stellar/validation";
import {
  SEP6_DEPOSIT_INSTRUCTIONS,
  SEP6_ERROR_PAYLOADS,
  SEP6_INFO_VALID,
  SEP6_WITHDRAW_INSTRUCTIONS,
} from "./fixtures/anchors/sep6";

/**
 * SEP-6 typed-client tests (issue #59): fixture-tested endpoints, every
 * documented error shape as a distinct result, hostile payment
 * instructions blocked, and exact fee/limit boundary math. Fetch and the
 * SEP-10 token are injected; no network.
 */

const serverKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 31));
const issuerKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 32));
const clientKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 33));
const ACCOUNT = clientKey.publicKey();

const config: AnchorConfig = {
  id: "example-anchor",
  name: "Example Anchor",
  homeDomain: "anchor.example.test",
  webAuthEndpoint: "https://anchor.example.test/auth",
  signingKey: serverKey.publicKey(),
  transferServerSep24: "https://anchor.example.test/sep24",
  sep6TransferServer: "https://anchor.example.test/sep6",
  assets: [{ code: "USDTEST", issuer: issuerKey.publicKey() }],
  network: "testnet",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function clientWith(handler: (url: string, init?: RequestInit) => Promise<Response>) {
  const fetchFn = vi.fn(handler);
  const client = new Sep6Client(config, {
    fetchFn: fetchFn as never,
    getToken: async () => "test-token",
  });
  return { client, fetchFn };
}

describe("SEP-6 /info (#59)", () => {
  it("parses typed info with decimal-string amounts", async () => {
    const { client, fetchFn } = clientWith(async () => jsonResponse(SEP6_INFO_VALID));
    const result = await client.info();
    expect(fetchFn.mock.calls[0][0]).toBe("https://anchor.example.test/sep6/info");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.value.deposit.USDTEST).toMatchObject({
      enabled: true,
      authenticationRequired: true,
      minAmount: "10",
      maxAmount: "5000",
      feeFixed: "1",
      feePercent: "0.25",
    });
    expect(result.value.withdraw.USDTEST.enabled).toBe(true);
    expect(result.value.transactionsEnabled).toBe(true);
    expect(result.value.feeEnabled).toBe(false);
  });

  it("maps an HTML error page to invalid-response, never renders it", async () => {
    const { client } = clientWith(
      async () =>
        new Response("<html><body>Bad Gateway</body></html>", {
          status: 502,
          headers: { "Content-Type": "text/html" },
        })
    );
    const result = await client.info();
    expect(result.kind).toBe("invalid-response");
    if (result.kind === "invalid-response") {
      expect(result.message).not.toContain("<");
    }
  });
});

describe("SEP-6 /deposit and /withdraw (#59)", () => {
  it("returns typed deposit instructions with the JWT attached", async () => {
    const { client, fetchFn } = clientWith(async () =>
      jsonResponse(SEP6_DEPOSIT_INSTRUCTIONS)
    );
    const result = await client.deposit({
      assetCode: "USDTEST",
      account: ACCOUNT,
      amount: "100",
    });
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toContain("/sep6/deposit?");
    expect(url).toContain("asset_code=USDTEST");
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer test-token"
    );
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.value).toMatchObject({
      how: "SYNTHETIC-BANK-REF-0001",
      id: "tx_sep6_dep_001",
      etaSeconds: 600,
      minAmount: "10",
      feePercent: "0.25",
    });
  });

  it("validates withdraw instructions and marks a good set actionable", async () => {
    const { client } = clientWith(async () =>
      jsonResponse({
        ...SEP6_WITHDRAW_INSTRUCTIONS,
        account_id: issuerKey.publicKey(),
        memo: "WDR-1",
      })
    );
    const result = await client.withdraw({
      assetCode: "USDTEST",
      account: ACCOUNT,
      amount: "100",
    });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.value.actionable).toBe(true);
    expect(result.value.review.blocked).toBe(false);
  });

  it.each([
    ["invalid destination", { account_id: "GNOTAREALADDRESS" }],
    ["memo over 28 bytes", { memo: "x".repeat(29) }],
    ["unknown memo type", { memo_type: "carrier-pigeon" }],
    ["missing destination", { account_id: undefined }],
  ])("blocks hostile withdraw instructions: %s", async (_label, patch) => {
    const { client } = clientWith(async () =>
      jsonResponse({
        ...SEP6_WITHDRAW_INSTRUCTIONS,
        account_id: issuerKey.publicKey(),
        memo: "WDR-1",
        ...patch,
      })
    );
    const result = await client.withdraw({
      assetCode: "USDTEST",
      account: ACCOUNT,
      amount: "100",
    });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.value.actionable).toBe(false);
    expect(result.value.review.blocked).toBe(true);
  });

  it("blocks when the amount is outside the limits in the same response", async () => {
    const { client } = clientWith(async () =>
      jsonResponse({
        ...SEP6_WITHDRAW_INSTRUCTIONS,
        account_id: issuerKey.publicKey(),
        memo: "WDR-1",
        min_amount: 200,
        max_amount: 5000,
      })
    );
    const result = await client.withdraw({
      assetCode: "USDTEST",
      account: ACCOUNT,
      amount: "100",
    });
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.value.actionable).toBe(false);
  });

  it("lists transactions, skipping malformed entries", async () => {
    const { client } = clientWith(async () =>
      jsonResponse({
        transactions: [
          { id: "tx-1", status: "completed", kind: "deposit" },
          { nope: true },
          { id: "tx-2", status: "pending_anchor" },
        ],
      })
    );
    const result = await client.transactions({ assetCode: "USDTEST", account: ACCOUNT });
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.value.map((t) => t.id)).toEqual(["tx-1", "tx-2"]);
    }
  });
});

describe("SEP-6 error taxonomy (#59)", () => {
  const origin = "https://anchor.example.test";

  it("maps each documented error shape to a distinct result with copy", () => {
    const pending = sep6ErrorResult(SEP6_ERROR_PAYLOADS.customerInfoStatus, 403, origin);
    expect(pending).toMatchObject({ kind: "customer-info-status", status: "pending" });

    const denied = sep6ErrorResult(
      { type: "customer_info_status", status: "denied" },
      403,
      origin
    );
    expect(denied).toMatchObject({ kind: "customer-info-status", status: "denied" });

    const nonInteractive = sep6ErrorResult(
      SEP6_ERROR_PAYLOADS.customerInfoNeeded,
      403,
      origin
    );
    expect(nonInteractive).toMatchObject({
      kind: "non-interactive-customer-info-needed",
      fields: ["first_name", "last_name"],
    });
    if (nonInteractive.kind === "non-interactive-customer-info-needed") {
      expect(nonInteractive.nextAction).toMatch(/does not collect|never|own site/i);
    }

    const auth = sep6ErrorResult(SEP6_ERROR_PAYLOADS.authenticationRequired, 403, origin);
    expect(auth.kind).toBe("authentication-required");

    const feeUpdate = sep6ErrorResult(
      { type: "transaction_requiring_fee_update", fee_fixed: "2", fee_percent: 0.5 },
      400,
      origin
    );
    expect(feeUpdate).toMatchObject({
      kind: "transaction-requiring-fee-update",
      feeFixed: "2",
      feePercent: "0.5",
    });

    const generic = sep6ErrorResult(SEP6_ERROR_PAYLOADS.badRequest, 400, origin);
    expect(generic).toMatchObject({ kind: "anchor-error", httpStatus: 400 });
  });

  it("accepts interactive KYC only on the allowlisted origin", () => {
    const ok = sep6ErrorResult(
      {
        type: "interactive_customer_info_needed",
        url: "https://anchor.example.test/kyc/session",
        id: "tx-9",
      },
      403,
      origin
    );
    expect(ok).toMatchObject({ kind: "interactive-customer-info-needed", id: "tx-9" });

    const hostile = sep6ErrorResult(
      {
        type: "interactive_customer_info_needed",
        url: "https://evil.example.test/kyc/session",
      },
      403,
      origin
    );
    expect(hostile.kind).toBe("invalid-response");
  });

  it("surfaces taxonomy results through the client, not as throws", async () => {
    const { client } = clientWith(async () =>
      jsonResponse(SEP6_ERROR_PAYLOADS.customerInfoNeeded, 403)
    );
    const result = await client.deposit({ assetCode: "USDTEST", account: ACCOUNT });
    expect(result.kind).toBe("non-interactive-customer-info-needed");
  });
});

describe("SEP-6 fee/limit math is exact (#59)", () => {
  const entry = normalizeAnchorInfo({
    anchorId: config.id,
    anchorName: config.name,
    sep: 6,
    fetchedAt: 0,
    info: SEP6_INFO_VALID,
    issuers: { USDTEST: issuerKey.publicKey() },
  }).entries.find((e) => e.direction === "deposit")!;

  it("computes fee_fixed + fee_percent exactly, rounding up sub-stroop", () => {
    // 100 units: fixed 1 + 0.25% of 100 = 1.25 exactly.
    expect(computeFee(entry, toStroops("100"))).toMatchObject({
      kind: "exact",
      fee: "1.25",
      exact: true,
    });
    // 10.0000001 units: 0.25% = 0.02500000025 -> sub-stroop, rounds up.
    const fee = computeFee(entry, toStroops("10.0000001"));
    expect(fee.kind).toBe("exact");
    if (fee.kind === "exact") {
      expect(fee.exact).toBe(false);
      expect(fee.feeStroops).toBe(toStroops("1.0250001"));
    }
  });

  it("checks limit boundaries exactly", () => {
    expect(checkLimits(entry, toStroops("10")).kind).toBe("ok");
    expect(checkLimits(entry, toStroops("9.9999999")).kind).toBe("below-min");
    expect(checkLimits(entry, toStroops("5000")).kind).toBe("ok");
    expect(checkLimits(entry, toStroops("5000.0000001")).kind).toBe("above-max");
  });
});
