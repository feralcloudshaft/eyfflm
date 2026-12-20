// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SendForm } from "../../components/SendForm";
import { click, createHarness, flush, typeInto, type Harness } from "./helpers";

/**
 * SendForm component states (issue #86). Wallet/Horizon are mocked at
 * the component boundary; no real seeds, no network.
 */

const VALID_DESTINATION = "GCDNJUBQSX7AJWLJACMJ7I4BC3Z47BQUTMHEICZLE6MU4KQBRYG5JY6B";
const SENDER_PUBLIC_KEY = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

const signAndSubmit = vi.fn(async () => "abc123hash");
const refresh = vi.fn(async () => {});
let wallet: Record<string, unknown>;

vi.mock("../../components/WalletProvider", () => ({
  useWallet: () => wallet,
}));

vi.mock("../../lib/stellar/draft", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/stellar/draft")>();
  return {
    ...actual,
    checkDestinationAccount: vi.fn(async () => ({ status: "exists" as const })),
  };
});

vi.mock("../../lib/stellar/payments", () => ({
  buildSendTransaction: vi.fn(() => ({ toXdr: () => "unsigned-xdr" })),
  estimateFeeXlm: vi.fn(() => "0.00001"),
  fetchBaseFee: vi.fn(async () => 100n),
  SequenceConflictError: class SequenceConflictError extends Error {},
}));

// Review now verifies the destination account on Horizon (#226); keep the
// real draft logic but stub that one network check.
vi.mock("../../lib/stellar/draft", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/stellar/draft")>();
  return {
    ...actual,
    checkDestinationAccount: vi.fn(async () => ({ status: "exists" as const })),
  };
});

function baseWallet() {
  return {
    publicKey: SENDER_PUBLIC_KEY,
    walletStatus: "unlocked",
    account: { sequence: "1" },
    balances: [
      {
        assetCode: "native",
        total: "100",
        available: "98.5",
        sellingLiabilities: "0",
        buyingLiabilities: "0",
      },
    ],
    reserve: {
      baseReserveXlm: "1",
      perEntryReserveXlm: "0.5",
      subentryCount: 1,
      totalReserved: "1.5",
      estimated: false,
    },
    notFunded: false,
    status: "ready",
    error: null,
    refresh,
    signAndSubmit,
    friendlyError: (e: unknown) => (e instanceof Error ? e.message : "error"),
  };
}

let h: Harness;

beforeEach(() => {
  // Drafts persist in localStorage (#226); isolate tests from each other.
  window.localStorage.clear();
  signAndSubmit.mockClear();
  refresh.mockClear();
  wallet = baseWallet();
  h = createHarness();
});

afterEach(async () => {
  await h.unmount();
});

describe("SendForm", () => {
  it("shows available-to-send context from the reserves breakdown", async () => {
    await h.render(<SendForm />);
    expect(h.text()).toContain("Available to send: 98.5 of 100 total");
    expect(h.text()).toContain("1.5 XLM minimum balance");
  });

  it("invalid address blocks review with an announced error", async () => {
    await h.render(<SendForm />);
    await typeInto(h.byLabel("Destination address"), "not-an-address");
    await typeInto(h.byLabel("Amount"), "1");
    await click(h.button("Review payment"));
    await flush();
    const alerts = h.byRole("alert");
    expect(alerts.some((a) => a.textContent?.includes("valid Stellar"))).toBe(true);
    expect(h.text()).not.toContain("Review payment\n");
    expect(signAndSubmit).not.toHaveBeenCalled();
  });

  it("invalid amount and over-available amount block with announced errors", async () => {
    await h.render(<SendForm />);
    await typeInto(h.byLabel("Destination address"), VALID_DESTINATION);
    await typeInto(h.byLabel("Amount"), "1.12345678");
    await click(h.button("Review payment"));
    await flush();
    expect(h.byRole("alert").some((a) => a.textContent?.includes("7 decimal"))).toBe(
      true
    );

    await typeInto(h.byLabel("Amount"), "99"); // > 98.5 available
    await click(h.button("Review payment"));
    await flush();
    expect(h.byRole("alert").some((a) => a.textContent?.includes("exceeds"))).toBe(true);
    expect(signAndSubmit).not.toHaveBeenCalled();
  });

  it("over-long memo blocks with a byte-length error", async () => {
    await h.render(<SendForm />);
    await typeInto(h.byLabel("Destination address"), VALID_DESTINATION);
    await typeInto(h.byLabel("Amount"), "1");
    await typeInto(h.byLabel("Memo"), "x".repeat(29));
    await click(h.button("Review payment"));
    await flush();
    expect(h.byRole("alert").some((a) => a.textContent?.includes("28 bytes"))).toBe(true);
  });

  it("memo counter counts UTF-8 bytes live against the 28-byte limit", async () => {
    await h.render(<SendForm />);
    const memo = h.byLabel("Memo");
    const counter = h.container.querySelector("#send-memo-counter");
    if (!counter) throw new Error("memo byte counter was not rendered");

    // Neutral when empty, associated with the field, and not a live
    // region (it must not announce every keystroke).
    expect(counter.textContent).toBe("0/28 bytes");
    expect(memo.getAttribute("aria-describedby")).toContain("send-memo-counter");
    expect(counter.getAttribute("aria-live")).toBeNull();
    expect(counter.getAttribute("role")).toBeNull();

    // Bytes, not characters: 7 four-byte emoji = exactly 28 bytes.
    await typeInto(memo, "🌑".repeat(7));
    expect(counter.textContent).toBe("28/28 bytes");

    // One more emoji jumps to 32 bytes and says so in text, not colour alone.
    await typeInto(memo, "🌑".repeat(8));
    expect(counter.textContent).toBe("32/28 bytes — over the limit");

    // 14 two-byte accented characters also land exactly on the limit.
    await typeInto(memo, "\u00e9".repeat(14));
    expect(counter.textContent).toBe("28/28 bytes");

    // Clearing returns to the neutral count.
    await typeInto(memo, "");
    expect(counter.textContent).toBe("0/28 bytes");
  });

  it("valid input reviews, then confirm submits exactly once", async () => {
    await h.render(<SendForm />);
    await typeInto(h.byLabel("Destination address"), VALID_DESTINATION);
    await typeInto(h.byLabel("Amount"), "2.5");
    await click(h.button("Review payment"));
    await flush();
    expect(h.text()).toContain("Review payment");
    // The review screen groups the destination address in blocks of four
    // for fingerprint checking, so compare with whitespace removed.
    expect(h.text().replace(/\s+/g, "")).toContain(VALID_DESTINATION);
    expect(signAndSubmit).not.toHaveBeenCalled();

    const confirm = h.button("Confirm and send on testnet");
    await click(confirm);
    await flush();
    expect(signAndSubmit).toHaveBeenCalledTimes(1);
    expect(h.text()).toContain("Payment sent");
    expect(h.text()).toContain("abc123hash");
  });

  it("requires keyboard-operable acknowledgement for a self-send warning", async () => {
    await h.render(<SendForm />);
    await typeInto(h.byLabel("Destination address"), SENDER_PUBLIC_KEY);
    await typeInto(h.byLabel("Amount"), "1");
    await click(h.button("Review payment"));
    await flush();

    expect(
      h.byRole("alert").some((item) => item.textContent?.includes("own wallet"))
    ).toBe(true);
    const confirm = h.button("Confirm and send on testnet");
    expect(confirm.disabled).toBe(true);

    const acknowledgement = h.container.querySelector<HTMLInputElement>(
      'input[type="checkbox"]'
    );
    if (!acknowledgement) throw new Error("self-send acknowledgement was not rendered");
    await click(acknowledgement);
    expect(confirm.disabled).toBe(false);
    await click(confirm);
    await flush();
    expect(signAndSubmit).toHaveBeenCalledTimes(1);
  });

  it("review button is disabled while account is loading/absent", async () => {
    wallet = { ...baseWallet(), account: null, status: "loading" };
    await h.render(<SendForm />);
    expect(h.button("Review payment").disabled).toBe(true);
  });
});
