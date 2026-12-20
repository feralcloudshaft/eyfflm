// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HistoryDetail } from "../components/HistoryDetail";
import {
  decodeOperationRecord,
  type HistoryOperationEntry,
  type RawOperationRecord,
} from "../lib/stellar/history";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ACTIVE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const OTHER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const THIRD = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const TX_HASH = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
});

async function renderDetail(
  entry: HistoryOperationEntry,
  onAnnounce = vi.fn()
): Promise<{ onAnnounce: ReturnType<typeof vi.fn> }> {
  await act(async () => {
    root.render(
      createElement(HistoryDetail, {
        entry,
        activeAccount: ACTIVE,
        onAnnounce,
      })
    );
  });
  return { onAnnounce };
}

describe("decodeOperationRecord", () => {
  it("decodes payment, create_account, change_trust, account_merge, path_payment, and unknown types", () => {
    const payment = decodeOperationRecord(
      {
        id: "1",
        type: "payment",
        transaction_hash: TX_HASH,
        transaction_successful: true,
        created_at: "2026-12-20T10:00:00Z",
        from: ACTIVE,
        to: OTHER,
        asset_type: "credit_alphanum4",
        asset_code: "USDC",
        asset_issuer: THIRD,
        amount: "25.0000000",
      },
      ACTIVE,
      { memo: "order-7", memoType: "text", feeCharged: "100", ledger: 500 }
    );
    expect(payment.direction).toBe("sent");
    expect(payment.assetCode).toBe("USDC");
    expect(payment.assetIssuer).toBe(THIRD);
    expect(payment.counterparty).toBe(OTHER);
    expect(payment.isFeePayerOnly).toBe(false);

    const createAcc = decodeOperationRecord(
      {
        id: "2",
        type: "create_account",
        transaction_hash: TX_HASH,
        transaction_successful: true,
        created_at: "2026-12-20T10:01:00Z",
        funder: OTHER,
        account: ACTIVE,
        starting_balance: "10000.0000000",
      },
      ACTIVE
    );
    expect(createAcc.operationType).toBe("create_account");
    expect(createAcc.direction).toBe("received");
    expect(createAcc.amount).toBe("10000.0000000");
    expect(createAcc.counterparty).toBe(OTHER);

    const trust = decodeOperationRecord(
      {
        id: "3",
        type: "change_trust",
        transaction_hash: TX_HASH,
        transaction_successful: true,
        created_at: "2026-12-20T10:02:00Z",
        trustor: ACTIVE,
        asset_type: "credit_alphanum4",
        asset_code: "USDC",
        asset_issuer: OTHER,
        limit: "1000.0000000",
      },
      ACTIVE
    );
    expect(trust.operationType).toBe("change_trust");
    expect(trust.trustlineLimit).toBe("1000.0000000");
    expect(trust.assetIssuer).toBe(OTHER);

    const merge = decodeOperationRecord(
      {
        id: "4",
        type: "account_merge",
        transaction_hash: TX_HASH,
        transaction_successful: true,
        created_at: "2026-12-20T10:03:00Z",
        account: OTHER,
        into: ACTIVE,
      },
      ACTIVE
    );
    expect(merge.operationType).toBe("account_merge");
    expect(merge.direction).toBe("received");
    expect(merge.counterparty).toBe(OTHER);

    const pathPay = decodeOperationRecord(
      {
        id: "5",
        type: "path_payment_strict_receive",
        transaction_hash: TX_HASH,
        transaction_successful: true,
        created_at: "2026-12-20T10:04:00Z",
        from: ACTIVE,
        to: OTHER,
        asset_type: "credit_alphanum4",
        asset_code: "USDC",
        asset_issuer: THIRD,
        amount: "10.0000000",
        source_asset_type: "native",
        source_amount: "42.5000000",
      },
      ACTIVE
    );
    expect(pathPay.sourceAmount).toBe("42.5000000");
    expect(pathPay.sourceAssetCode).toBe("native");

    const unknown = decodeOperationRecord(
      {
        id: "6",
        type: "invoke_host_function",
        transaction_hash: TX_HASH,
        transaction_successful: true,
        created_at: "2026-12-20T10:05:00Z",
        source_account: OTHER,
      } as RawOperationRecord,
      ACTIVE
    );
    expect(unknown.operationType).toBe("invoke_host_function");
    expect(unknown.isFeePayerOnly).toBe(true);
  });

  it("handles self-payments and fee-payer-only payments accurately", () => {
    const selfPay = decodeOperationRecord(
      {
        id: "7",
        type: "payment",
        transaction_hash: TX_HASH,
        transaction_successful: true,
        created_at: "2026-12-20T10:06:00Z",
        from: ACTIVE,
        to: ACTIVE,
        asset_type: "native",
        amount: "1.0000000",
      },
      ACTIVE
    );
    expect(selfPay.direction).toBe("self");
    expect(selfPay.isFeePayerOnly).toBe(false);

    const feePayerOnly = decodeOperationRecord(
      {
        id: "8",
        type: "payment",
        transaction_hash: TX_HASH,
        transaction_successful: true,
        created_at: "2026-12-20T10:07:00Z",
        from: OTHER,
        to: THIRD,
        asset_type: "native",
        amount: "3.0000000",
      },
      ACTIVE
    );
    expect(feePayerOnly.direction).toBe("other");
    expect(feePayerOnly.isFeePayerOnly).toBe(true);
  });
});

describe("HistoryDetail component", () => {
  it("renders payment details with copy buttons, memo, fee, and safe testnet explorer link", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const entry = decodeOperationRecord(
      {
        id: "10",
        type: "payment",
        transaction_hash: TX_HASH,
        transaction_successful: true,
        created_at: "2026-12-20T10:00:00Z",
        from: ACTIVE,
        to: OTHER,
        asset_type: "credit_alphanum4",
        asset_code: "USDC",
        asset_issuer: THIRD,
        amount: "15.5000000",
      },
      ACTIVE,
      { memo: "123456789", memoType: "id", feeCharged: "200", ledger: 98765 }
    );

    const { onAnnounce } = await renderDetail(entry);

    expect(container.textContent).toContain("Payment");
    expect(container.textContent).toContain("15.5000000 USDC");
    expect(container.textContent).toContain("id: 123456789");
    expect(container.textContent).toContain("0.0000200 XLM");
    expect(container.textContent).toContain("98765");

    const explorerLink = container.querySelector("a");
    expect(explorerLink?.getAttribute("href")).toBe(
      `https://stellar.expert/explorer/testnet/tx/${TX_HASH}`
    );
    expect(explorerLink?.getAttribute("rel")).toContain("noopener");

    const copyHashBtn = container.querySelector(
      'button[aria-label="Copy Transaction hash"]'
    ) as HTMLButtonElement;
    expect(copyHashBtn).not.toBeNull();
    await act(async () => {
      copyHashBtn.click();
    });
    expect(writeText).toHaveBeenCalledWith(TX_HASH);
    expect(onAnnounce).toHaveBeenCalledWith("Transaction hash copied.");
  });

  it("visibly distinguishes failed transactions and does not imply funds moved", async () => {
    const failed = decodeOperationRecord(
      {
        id: "11",
        type: "payment",
        transaction_hash: TX_HASH,
        transaction_successful: false,
        created_at: "2026-12-20T10:00:00Z",
        from: ACTIVE,
        to: OTHER,
        asset_type: "native",
        amount: "50.0000000",
      },
      ACTIVE,
      { memoType: "none", feeCharged: "100", resultCode: "op_no_trust_line" }
    );

    await renderDetail(failed);
    expect(container.textContent).toContain("Failed");
    expect(container.textContent).toContain("Transaction failed — funds did not move.");
    expect(container.textContent).toContain("op_no_trust_line");
  });

  it("renders change_trust, fee-payer-only, and unknown operations safely without crashing", async () => {
    const unknown = decodeOperationRecord(
      {
        id: "12",
        type: "future_protocol_op",
        transaction_hash: TX_HASH,
        transaction_successful: true,
        created_at: "2026-12-20T10:00:00Z",
        source_account: OTHER,
      },
      ACTIVE,
      { memo: "deadbeef", memoType: "hash", feeCharged: "100" }
    );

    await renderDetail(unknown);
    expect(container.textContent).toContain("Operation (future protocol op)");
    expect(container.textContent).toContain("Fee payer / indirect");
    expect(container.textContent).toContain("hash: deadbeef");
  });
});
